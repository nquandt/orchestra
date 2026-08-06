import {
  ACP_METHODS,
  ACP_PROTOCOL_VERSION,
  acpModeIdFor,
  acpText,
  configSelectOptions,
  MODEL_CONFIG_ID,
  orchestraModeFor,
  writeOrchestraMeta,
  type AcpNewSessionResponse,
  type AcpPromptResponse,
  type AcpSessionConfigOption,
  type AcpSessionMode,
  type AcpSessionNotification,
  type AgentEvent,
  type AgentMode,
  type ModelInfo,
  type ToolDefinition,
} from "@orchestra/agent";
import { AcpConnection, AcpRpcError } from "./connection.js";
import { AcpTurnTranslator, planEntries } from "./translate.js";
import type { PlanEntry, TurnExecutor } from "../types.js";

/** How the executor reaches an agent process. Injectable so tests need no real spawn. */
export interface AcpTransport {
  /** Frames to the agent's stdin. */
  send(frame: string): void | Promise<void>;
  /** Stop the agent. Resolves once it is gone. */
  kill(): Promise<void>;
  /** Resolves with the exit code when the process ends. */
  readonly exited: Promise<number>;
}

export interface AcpExecutorOptions {
  model: ModelInfo;
  cwd: string;
  systemPrompt: string;
  tools: ToolDefinition[];
  maxSteps: number;
  agentMode: AgentMode;
  /** Restored conversation history when resuming a persisted session. */
  initialHistory?: unknown[];
  /** Restored rolling memory when resuming. */
  initialMemory?: unknown;
  /** Emitted when the agent publishes a plan (ACP `plan` update). */
  onPlan?: (entries: PlanEntry[]) => void;
  /** Emitted when the agent reports its own mode changed. */
  onModeChanged?: (mode: AgentMode) => void;
  log: (message: string) => void;
  logError: (message: string, err?: unknown) => void;
  /** Builds the transport. `connect` wires stdout back through `receive`. */
  connect: (receive: (chunk: string) => void, onExit: (code: number) => void) => Promise<AcpTransport>;
}

/**
 * A `TurnExecutor` backed by an ACP agent running as a subprocess.
 *
 * Stands exactly where the in-process `AgentSession` stands, so `AgentHarness` keeps
 * every bit of its multi-turn policy — auto-continue, deliverables, NEEDS_HUMAN,
 * step-limit continuation, idle timeout, rate-limit retry — and no ACP agent has to
 * implement any of it. See spec/openspecs/acp-harness.md.
 */
export class AcpTurnExecutor implements TurnExecutor {
  private readonly opts: AcpExecutorOptions;
  private readonly handlers = new Set<(event: AgentEvent) => void | Promise<void>>();
  private connection?: AcpConnection;
  private transport?: AcpTransport;
  private sessionId = "";
  private translator?: AcpTurnTranslator;
  private currentModel: ModelInfo;
  private mode: AgentMode;
  private availableModes: AcpSessionMode[] = [];
  private configOptions: AcpSessionConfigOption[] = [];
  private cancelRequested = false;
  private exitCode: number | null = null;
  private pendingContextReset = false;

  constructor(options: AcpExecutorOptions) {
    this.opts = options;
    this.currentModel = options.model;
    this.mode = options.agentMode;
  }

  get model(): ModelInfo {
    return this.currentModel;
  }

  subscribe(handler: (event: AgentEvent) => void | Promise<void>): () => void {
    this.handlers.add(handler);
    return () => this.handlers.delete(handler);
  }

  /**
   * Awaited, sequentially, like the in-process loop. Not a detail: the harness's
   * `agentEnded` guard suppresses everything after `agent_end`, and it can only do that
   * if handlers run in order. Firing and forgetting lets `turn_end` overtake the
   * `agent_end` meant to suppress it.
   */
  private async emit(event: AgentEvent): Promise<void> {
    for (const handler of this.handlers) await handler(event);
  }

  /**
   * Serializes update handling behind the turn.
   *
   * `session/update` notifications arrive on the read pump while `session/prompt` is
   * still in flight, so without a queue the translator could interleave two updates and
   * emit a `message_end` between a tool's start and its result.
   */
  private queue: Promise<void> = Promise.resolve();

  private enqueue(work: () => Promise<void>): Promise<void> {
    this.queue = this.queue.then(work).catch((err) => this.opts.logError("acp update failed", err));
    return this.queue;
  }

  async start(): Promise<void> {
    const connection = new AcpConnection({
      send: (frame) => this.transport!.send(frame),
      onNotification: (notification) => {
        if (notification.method !== ACP_METHODS.sessionUpdate) return;
        const params = notification.params as AcpSessionNotification | undefined;
        if (!params?.update) return;
        this.onUpdate(params);
      },
      log: (message) => this.opts.log(`acp: ${message}`),
    });
    this.connection = connection;

    this.transport = await this.opts.connect(
      (chunk) => connection.receive(chunk),
      (code) => {
        this.exitCode = code;
        connection.flush();
        // A non-zero exit mid-turn must surface as a turn error, not as silence: the
        // harness would otherwise sit on its prompt timeout with an empty transcript.
        connection.close(
          code === 0 ? "agent exited" : `agent exited with code ${code}`,
        );
      },
    );

    const init = await connection.request<{ protocolVersion?: number }>(ACP_METHODS.initialize, {
      protocolVersion: ACP_PROTOCOL_VERSION,
      clientInfo: { name: "orchestra-harness" },
      clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
    });
    if (typeof init?.protocolVersion === "number" && init.protocolVersion > ACP_PROTOCOL_VERSION) {
      this.opts.log(
        `agent speaks ACP v${init.protocolVersion}, this client speaks v${ACP_PROTOCOL_VERSION} — continuing on v${ACP_PROTOCOL_VERSION}`,
      );
    }

    const session = await connection.request<AcpNewSessionResponse>(ACP_METHODS.sessionNew, {
      cwd: this.opts.cwd,
      mcpServers: [],
      // The composed system prompt and any restored history. ACP has no field for either:
      // `session/load` and `session/resume` assume the *agent* persists sessions, and Orchestra
      // resumes into a fresh sandbox that has nothing to load. `_meta` is the protocol's sanctioned
      // extension point, and an agent that ignores it starts fresh with its own prompt — which is
      // the documented behavior for an agent that is not ours.
      _meta: writeOrchestraMeta({
        systemPrompt: this.opts.systemPrompt || undefined,
        history: this.opts.initialHistory,
        memory: this.opts.initialMemory,
        maxSteps: this.opts.maxSteps,
      }),
    });
    this.sessionId = session.sessionId;
    this.availableModes = session.modes?.availableModes ?? [];
    this.configOptions = session.configOptions ?? [];

    if (this.mode !== "agent") await this.pushMode(this.mode);
  }

  /**
   * Ask the agent to switch modes, where it advertises a matching one.
   *
   * A mode the agent does not advertise is reported rather than assumed: mode ids are
   * per-agent strings we do not control, and silently proceeding as though a mode had
   * been applied is precisely the failure ADR-19 is about — a control that never fires
   * looks identical to one that is working.
   */
  private async pushMode(mode: AgentMode): Promise<void> {
    if (!this.connection || this.connection.isClosed) return;
    const modeId = acpModeIdFor(mode, this.availableModes);
    if (!modeId) {
      this.opts.log(
        `agent does not advertise a "${mode}" mode (has: ${
          this.availableModes.map((m) => m.id).join(", ") || "none"
        }) — mode not applied`,
      );
      return;
    }
    try {
      await this.connection.request(ACP_METHODS.sessionSetMode, {
        sessionId: this.sessionId,
        modeId,
      });
    } catch (err) {
      this.opts.logError(`session/set_mode to "${modeId}" failed`, err);
    }
  }

  private onUpdate(notification: AcpSessionNotification): void {
    const update = notification.update;

    const entries = planEntries(update);
    if (entries) {
      this.opts.onPlan?.(entries);
      return;
    }

    if (update.sessionUpdate === "current_mode_update") {
      const reported = orchestraModeFor(String((update as { currentModeId?: string }).currentModeId ?? ""));
      if (reported) {
        this.mode = reported;
        this.opts.onModeChanged?.(reported);
      }
      return;
    }

    const translator = this.translator;
    if (translator) void this.enqueue(() => translator.handle(update));
  }

  async prompt(text: string): Promise<void> {
    if (!this.connection) throw new Error("ACP executor not started");
    if (this.connection.isClosed) {
      throw new Error(
        this.exitCode === null ? "ACP agent is not running" : `ACP agent exited with code ${this.exitCode}`,
      );
    }

    this.cancelRequested = false;
    const translator = new AcpTurnTranslator({
      emit: (event) => this.emit(event),
      model: this.currentModel,
      maxSteps: this.opts.maxSteps,
    });
    this.translator = translator;
    await this.enqueue(() => translator.beginTurn());

    // "Build" (fresh context) asked for a reset before this specific turn. `_meta` is
    // the only channel — ACP has no RPC for resetting a running session's memory.
    const meta = this.pendingContextReset ? writeOrchestraMeta({ resetContext: true }) : undefined;
    this.pendingContextReset = false;

    try {
      const reply = await this.connection.request<AcpPromptResponse>(ACP_METHODS.sessionPrompt, {
        sessionId: this.sessionId,
        prompt: [acpText(text)],
        ...(meta ? { _meta: meta } : {}),
      });
      // Drain updates still queued behind the reply before closing the turn — the reply
      // can win the race against the last `session/update` on the same pipe.
      await this.queue;
      await this.enqueue(() => translator.endTurn(reply?.stopReason ?? "end_turn"));
    } catch (err) {
      await this.queue.catch(() => {});
      if (this.cancelRequested) {
        // An abort races the reply: the agent may answer `cancelled`, or the connection
        // may close first. Either way the turn ended because we asked, and reporting it
        // as a failure would put a spurious error in the transcript.
        await this.enqueue(() => translator.endTurn("cancelled"));
        return;
      }
      const message =
        err instanceof AcpRpcError ? err.message : ((err as Error).message ?? String(err));
      await this.enqueue(() => translator.endTurn(null, { message }));
    } finally {
      this.translator = undefined;
    }
  }

  async abort(): Promise<void> {
    this.cancelRequested = true;
    if (!this.connection || this.connection.isClosed) return;
    try {
      await this.connection.notify(ACP_METHODS.sessionCancel, { sessionId: this.sessionId });
    } catch (err) {
      this.opts.logError("session/cancel failed", err);
    }
  }

  /**
   * Switch the model, over ACP's standard session config options.
   *
   * `session/set_config_option` against a `SessionConfigSelect` is how the protocol models this,
   * so `/model` and the web switcher keep working over ACP without an extension — and a generic
   * ACP client driving our agent gets the same picker. An agent that advertises no such option is
   * reported rather than silently ignored; the local record still moves so events carry the id the
   * caller asked for.
   */
  setModel(model: ModelInfo): void {
    const previous = this.currentModel;
    this.currentModel = model;
    if (model.id === previous.id) return;

    const option = this.configOptions.find((o) => o.id === MODEL_CONFIG_ID);
    if (!option) {
      this.opts.log(
        `model change to "${model.id}" not applied: this agent advertises no "${MODEL_CONFIG_ID}" config option`,
      );
      return;
    }
    const choices = configSelectOptions(option);
    if (choices.length > 0 && !choices.some((c) => c.value === model.id)) {
      this.opts.log(
        `model change to "${model.id}" not applied: the agent offers ${choices.map((c) => c.value).join(", ")}`,
      );
      return;
    }

    // Fire-and-forget with a logged failure: `TurnExecutor.setModel` is synchronous because the
    // in-process session's is, and making it async would ripple through the harness for one
    // caller. The switch takes effect from the next turn either way.
    void this.connection
      ?.request(ACP_METHODS.sessionSetConfigOption, {
        sessionId: this.sessionId,
        configId: MODEL_CONFIG_ID,
        value: model.id,
      })
      .catch((err) => this.opts.logError(`session/set_config_option failed`, err));
  }

  /**
   * Applied at `session/new`, not here.
   *
   * The prompt Orchestra composes — worker profile, AGENTS.md, validation directive, agent
   * definition, mode directive — travels in the session's `_meta`. ACP has no method to replace a
   * running agent's prompt, so a mid-session change (a `/model` that resolves an agent definition)
   * cannot take effect until the next session. Logged rather than silently dropped: a prompt that
   * does not apply is the kind of thing that is otherwise only discovered by wondering why the
   * agent ignored its instructions.
   */
  setSystemPrompt(text: string): void {
    if (text && text !== this.opts.systemPrompt) {
      this.opts.log(
        "system prompt changed mid-session — ACP cannot replace a running agent's prompt, so it applies from the next session",
      );
    }
  }

  /**
   * Tools belong to the agent, so gating happens through `session/set_mode` instead.
   * The harness passes the mode's tool list; what matters here is the mode it implies.
   */
  setTools(_tools: ToolDefinition[]): void {
    void _tools;
  }

  /** Called by `AgentHarness.setMode` via the harness's ACP wiring. */
  async applyMode(mode: AgentMode): Promise<void> {
    this.mode = mode;
    await this.pushMode(mode);
  }

  /**
   * "Build" (fresh context): the executor doesn't own the remote session's memory, so
   * this only flags the reset — `prompt()` attaches it to the next `session/prompt` via
   * `_meta`, the one channel ACP leaves for something the protocol doesn't model.
   */
  resetContext(): void {
    this.pendingContextReset = true;
  }

  async dispose(): Promise<void> {
    this.connection?.close("executor disposed");
    try {
      await this.transport?.kill();
    } catch (err) {
      this.opts.logError("failed to stop ACP agent", err);
    }
  }
}
