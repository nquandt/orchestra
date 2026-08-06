/**
 * `orchestra-agent acp` — Orchestra's own agent served over the Agent Client Protocol.
 *
 * Why this exists when the in-process path already works: it makes the *client* side of
 * ACP testable against an agent whose behavior we can diff against. The same scripted
 * scenario driven through `createSession()` directly and through this server must
 * produce the same event stream, which is an equality assertion no external agent
 * could give us. See spec/openspecs/acp-harness.md.
 *
 * Lives in `@orchestra/agent`, not `@orchestra/harness`: the layering rule is
 * Agent → Harness → AgentClient, and a server must not depend on the harness that will
 * drive it.
 */
import { createSession, resolveModel, type AgentSession } from "../session.js";
import { buildToolsForMode, describeModeForModel } from "../tools/index.js";
import {
  createBackgroundBashRegistry,
  killAllBackground,
  type BackgroundBashRegistry,
} from "../tools/background-bash.js";
import { isAgentMode, type AgentMode, type ModelInfo } from "../types.js";
import type { AgentEvent } from "../events.js";
import type { ModelProvider } from "../provider/model-provider.js";
import { extractAssistantText } from "../events.js";
import {
  encodeFrame,
  isNotification,
  isRequest,
  NdjsonDecoder,
  RPC_ERRORS,
  type JsonRpcId,
  type JsonRpcMessage,
} from "./codec.js";
import {
  ACP_METHODS,
  ACP_PROTOCOL_VERSION,
  acpText,
  contentBlockText,
  MODEL_CONFIG_ID,
  orchestraModeFor,
  readOrchestraMeta,
  writeOrchestraUsage,
  type AcpContentBlock,
  type AcpPlanEntry,
  type AcpSessionConfigOption,
  type AcpSessionMode,
  type AcpSessionUpdate,
  type AcpStopReason,
  type AcpTokenUsage,
} from "./protocol.js";
import type { Message } from "../types.js";
import type { SessionMemory } from "../context/types.js";

/** The modes this agent advertises, in Orchestra's vocabulary. */
const AVAILABLE_MODES: AcpSessionMode[] = [
  { id: "agent", name: "Agent", description: "Full tool access: read, edit, write, commit." },
  { id: "plan", name: "Plan", description: "Read-only investigation that publishes a plan." },
  { id: "ask", name: "Ask", description: "Read-only questions and answers about the repository." },
];

export interface AcpServerOptions {
  /** Where frames go. Captured before stdout is redirected — see `serveAcpOverStdio`. */
  write: (frame: string) => void;
  /** Diagnostics. Must never reach stdout. */
  log: (message: string) => void;
  /** Injected for tests; production resolves against Foundry. */
  provider?: ModelProvider;
  model?: ModelInfo;
  defaultCwd: string;
  requestedModel?: string;
  maxSteps?: number;
  systemPrompt?: string;
}

/** What a turn's `agent_end` said, held until the `session/prompt` reply is written. */
interface TurnOutcome {
  hitStepLimit: boolean;
  isError: boolean;
  error?: string;
}

interface ServerSession {
  id: string;
  session: AgentSession;
  cwd: string;
  mode: AgentMode;
  /** Set while a prompt is in flight so session/cancel can answer honestly. */
  cancelled: boolean;
  /**
   * One registry for the whole session's lifetime, reused across every mode switch — see
   * `applyMode`/`newSession`, which always pass this same reference into `buildTools`.
   */
  backgroundBash: BackgroundBashRegistry;
}

/**
 * The protocol half. Transport-agnostic on purpose: `handle()` takes a decoded message
 * and `options.write` takes a frame, so the same server runs over stdio in production
 * and over an in-memory pipe in tests.
 */
export class AcpServer {
  private readonly opts: AcpServerOptions;
  private readonly sessions = new Map<string, ServerSession>();
  private sessionCounter = 0;
  private provider?: ModelProvider;
  private model?: ModelInfo;

  constructor(options: AcpServerOptions) {
    this.opts = options;
    this.provider = options.provider;
    this.model = options.model;
  }

  private send(msg: JsonRpcMessage): void {
    this.opts.write(encodeFrame(msg));
  }

  private notify(sessionId: string, update: AcpSessionUpdate): void {
    this.send({
      jsonrpc: "2.0",
      method: ACP_METHODS.sessionUpdate,
      params: { sessionId, update },
    });
  }

  private respond(id: JsonRpcId, result: unknown): void {
    this.send({ jsonrpc: "2.0", id, result });
  }

  private fail(id: JsonRpcId, code: number, message: string): void {
    this.send({ jsonrpc: "2.0", id, error: { code, message } });
  }

  async handle(msg: JsonRpcMessage): Promise<void> {
    if (isNotification(msg)) {
      if (msg.method === ACP_METHODS.sessionCancel) {
        const sessionId = (msg.params as { sessionId?: string } | undefined)?.sessionId ?? "";
        const entry = this.sessions.get(sessionId);
        if (entry) {
          entry.cancelled = true;
          killAllBackground(entry.backgroundBash);
          await entry.session.abort();
        }
      }
      // Unknown notifications are ignored by design: a notification has no reply, so
      // rejecting one would be a message into the void.
      return;
    }

    if (!isRequest(msg)) return;

    try {
      switch (msg.method) {
        case ACP_METHODS.initialize:
          this.respond(msg.id, {
            protocolVersion: ACP_PROTOCOL_VERSION,
            agentInfo: { name: "orchestra-agent" },
            agentCapabilities: {
              loadSession: false,
              promptCapabilities: { image: false, audio: false, embeddedContext: false },
            },
            authMethods: [],
          });
          return;

        case ACP_METHODS.sessionNew:
          await this.newSession(msg.id, msg.params as { cwd?: string } | undefined);
          return;

        case ACP_METHODS.sessionSetMode:
          this.setMode(msg.id, msg.params as { sessionId?: string; modeId?: string } | undefined);
          return;

        case ACP_METHODS.sessionSetConfigOption:
          await this.setConfigOption(
            msg.id,
            msg.params as { sessionId?: string; configId?: string; value?: string } | undefined,
          );
          return;

        case ACP_METHODS.sessionPrompt:
          await this.prompt(
            msg.id,
            msg.params as { sessionId?: string; prompt?: AcpContentBlock[]; _meta?: unknown } | undefined,
          );
          return;

        default:
          this.fail(msg.id, RPC_ERRORS.methodNotFound, `unknown method "${msg.method}"`);
          return;
      }
    } catch (err) {
      const message = (err as Error).message ?? String(err);
      this.opts.log(`request ${msg.method} failed: ${message}`);
      this.fail(msg.id, RPC_ERRORS.internalError, message);
    }
  }

  private async newSession(
    id: JsonRpcId,
    params: { cwd?: string; _meta?: unknown } | undefined,
  ): Promise<void> {
    const cwd = params?.cwd || this.opts.defaultCwd;

    if (!this.provider || !this.model) {
      const resolved = await resolveModel(this.opts.requestedModel, this.provider);
      this.provider = resolved.client;
      this.model = this.model ?? resolved.model;
    }

    // Everything ACP has no field for: the composed system prompt, and the history/memory of a
    // session Orchestra is resuming into a fresh sandbox. See OrchestraSessionMeta for why this
    // cannot go through session/load.
    const meta = readOrchestraMeta(params?._meta);
    const history = Array.isArray(meta.history) ? (meta.history as Message[]) : undefined;

    const sessionId = `orca-acp-${++this.sessionCounter}`;
    const mode: AgentMode = "agent";
    const backgroundBash = createBackgroundBashRegistry();
    const entry: ServerSession = {
      id: sessionId,
      cwd,
      mode,
      cancelled: false,
      backgroundBash,
      session: createSession({
        cwd,
        model: this.model!,
        client: this.provider!,
        // No mode note baked in here: a caller that constructs a session directly at a
        // non-"agent" mode (e.g. `AgentHarness`, whose executor immediately follows
        // `session/new` with `session/set_mode` when its configured mode isn't "agent")
        // gets the note through the normal `applyMode` path below instead — which also
        // keeps this identical to the in-process executor's initial prompt (asserted by
        // `acp/parity.behavior.test.ts`'s "the system prompt crosses the protocol").
        systemPrompt: meta.systemPrompt ?? this.opts.systemPrompt ?? "",
        tools: this.buildTools(sessionId, mode, backgroundBash),
        maxSteps: meta.maxSteps ?? this.opts.maxSteps,
        initialHistory: history,
        initialMemory: (meta.memory ?? undefined) as SessionMemory | undefined,
      }),
    };
    this.sessions.set(sessionId, entry);
    this.subscribe(entry);

    if (history?.length) {
      this.opts.log(`session ${sessionId} resumed with ${history.length} restored messages`);
    }

    this.respond(id, {
      sessionId,
      modes: { currentModeId: mode, availableModes: AVAILABLE_MODES },
      configOptions: await this.configOptions(),
    });
  }

  /**
   * The model selector, as a standard `SessionConfigSelect`.
   *
   * ACP models this properly, so switching models is `session/set_config_option` rather than an
   * extension — which also means a generic ACP client (Zed) gets Orchestra's model picker for free.
   */
  private async configOptions(): Promise<AcpSessionConfigOption[]> {
    let options: Array<{ value: string; name: string }> = [];
    try {
      const models = await this.provider!.listModels();
      options = models.map((m) => ({ value: m.id, name: `${m.publisher}/${m.id}` }));
    } catch (err) {
      // A provider that cannot list models is not a reason to fail session creation — the session
      // runs on the model it already resolved, it simply cannot offer alternatives.
      this.opts.log(`listing models for the config option failed: ${(err as Error).message}`);
      options = this.model ? [{ value: this.model.id, name: this.model.id }] : [];
    }
    return [
      {
        id: MODEL_CONFIG_ID,
        name: "Model",
        description: "Which model deployment answers this session.",
        currentValue: this.model?.id,
        options: { options },
      },
    ];
  }

  private async setConfigOption(
    id: JsonRpcId,
    params: { sessionId?: string; configId?: string; value?: string } | undefined,
  ): Promise<void> {
    const entry = this.sessions.get(params?.sessionId ?? "");
    if (!entry) {
      this.fail(id, RPC_ERRORS.invalidParams, `unknown session "${params?.sessionId ?? ""}"`);
      return;
    }
    if (params?.configId !== MODEL_CONFIG_ID) {
      this.fail(id, RPC_ERRORS.invalidParams, `unknown config option "${params?.configId ?? ""}"`);
      return;
    }

    const requested = params.value ?? "";
    const models = await this.provider!.listModels();
    const model = models.find((m) => m.id === requested);
    if (!model) {
      this.fail(
        id,
        RPC_ERRORS.invalidParams,
        `Unknown model "${requested}". Available: ${models.map((m) => m.id).join(", ")}`,
      );
      return;
    }

    this.model = model;
    entry.session.setModel(model);
    this.respond(id, { configOptions: await this.configOptions() });
  }

  private buildTools(sessionId: string, mode: AgentMode, backgroundBash: BackgroundBashRegistry) {
    return buildToolsForMode(mode, {
      onPlan: (entries: AcpPlanEntry[]) =>
        this.notify(sessionId, { sessionUpdate: "plan", entries }),
      backgroundBash,
    });
  }

  /**
   * Swap the tool set for `mode` and tell the model it did, via a history note rather
   * than a system prompt edit. `setTools` alone is silent — see `describeModeForModel`
   * for why the model needs telling — but the system prompt sits at the head of every
   * request, so rewriting it on every mode switch would invalidate the cached prefix of
   * the whole conversation so far on each switch. `injectNote` appends instead, which
   * keeps that prefix byte-identical and eligible for cache reuse.
   */
  private applyMode(entry: ServerSession, mode: AgentMode): void {
    const tools = this.buildTools(entry.id, mode, entry.backgroundBash);
    entry.mode = mode;
    entry.session.setTools(tools);
    entry.session.injectNote(describeModeForModel(mode, tools));
  }

  private setMode(
    id: JsonRpcId,
    params: { sessionId?: string; modeId?: string } | undefined,
  ): void {
    const entry = this.sessions.get(params?.sessionId ?? "");
    if (!entry) {
      this.fail(id, RPC_ERRORS.invalidParams, `unknown session "${params?.sessionId ?? ""}"`);
      return;
    }
    const requested = params?.modeId ?? "";
    // Accept our ids and ACP's canonical ones (`architect` → `plan`), so a client
    // written against the published vocabulary is not silently ignored.
    const mode = isAgentMode(requested) ? requested : orchestraModeFor(requested);
    if (!mode) {
      this.fail(id, RPC_ERRORS.invalidParams, `unknown mode "${requested}"`);
      return;
    }
    this.applyMode(entry, mode);
    this.respond(id, { modes: { currentModeId: mode, availableModes: AVAILABLE_MODES } });
    this.notify(entry.id, { sessionUpdate: "current_mode_update", currentModeId: mode });
  }

  private async prompt(
    id: JsonRpcId,
    params: { sessionId?: string; prompt?: AcpContentBlock[]; _meta?: unknown } | undefined,
  ): Promise<void> {
    const entry = this.sessions.get(params?.sessionId ?? "");
    if (!entry) {
      this.fail(id, RPC_ERRORS.invalidParams, `unknown session "${params?.sessionId ?? ""}"`);
      return;
    }

    const text = (params?.prompt ?? []).map(contentBlockText).join("");
    entry.cancelled = false;
    this.lastTurn = null;

    // "Build" (fresh context): reset rolling-memory bookkeeping before this turn runs,
    // so it composes as if it were turn 1 of a new session. Rides `_meta` because this
    // applies to one turn of an already-running session, not session construction.
    if (readOrchestraMeta(params?._meta).resetContext) entry.session.resetContext();

    let stopReason: AcpStopReason = "end_turn";
    try {
      await entry.session.prompt(text);
    } catch (err) {
      // An abort surfaces as a thrown AbortError. `cancelled` MUST be the answer when
      // the client asked for it, even though the underlying operation threw — that is
      // how the client tells an abort it requested from a crash it did not.
      if (!entry.cancelled) {
        const message = (err as Error).message ?? String(err);
        this.opts.log(`turn failed: ${message}`);
        this.fail(id, RPC_ERRORS.internalError, message);
        return;
      }
    }

    const outcome = this.takeLastTurn();

    if (entry.cancelled) {
      this.respond(id, { stopReason: "cancelled" });
      return;
    }

    // A provider error does not throw out of prompt() — the loop reports it on
    // agent_end and resolves. ACP has no field for it on a successful reply, so it is
    // reported as a JSON-RPC error, which is also how *any* ACP agent reports a failed
    // turn. The client turns it back into an errored agent_end.
    if (outcome?.isError) {
      // Deliberately not substituted with a generic "agent turn failed": a provider can
      // report an error with no message, and inventing text here would put a string in
      // the ACP transcript that the in-process transcript does not have. The empty
      // message is the honest translation, and the client turns it back into `undefined`.
      this.fail(id, RPC_ERRORS.internalError, outcome.error ?? "");
      return;
    }

    if (outcome?.hitStepLimit) stopReason = "max_turn_requests";
    this.respond(id, { stopReason });
  }

  /** The last turn's agent_end, read when answering `session/prompt`. */
  private lastTurn: TurnOutcome | null = null;

  private takeLastTurn(): TurnOutcome | null {
    const outcome = this.lastTurn;
    this.lastTurn = null;
    return outcome;
  }

  /**
   * `AgentEvent` → `session/update`. The inverse lives in the harness's `translate.ts`,
   * and the pair is round-trip tested: what does not survive both directions is a
   * parity failure, not a rendering quirk.
   */
  private subscribe(entry: ServerSession): void {
    /** Text already sent as chunks for the message currently being built. */
    let streamedText = "";
    /** Last composed-context figures, folded into the next usage_update. */
    let lastContext: { used: number; window: number; recentIncludedCount: number } = {
      used: 0,
      window: 0,
      recentIncludedCount: 0,
    };

    entry.session.subscribe((event: AgentEvent) => {
      switch (event.type) {
        case "message_update": {
          const delta = event.assistantMessageEvent?.delta;
          if (delta) {
            streamedText += delta;
            this.notify(entry.id, {
              sessionUpdate: "agent_message_chunk",
              content: acpText(delta),
            });
          }
          break;
        }

        case "message_end": {
          // Over ACP a message *is* the sum of its chunks: a client can only reconstruct
          // what was streamed. A provider that returns text without streaming it — which
          // any non-streaming backend can do — would otherwise vanish across the
          // protocol, visible in-process and absent over ACP. Found by the parity gate.
          // No `message_end` update is invented; the missing text is simply chunked, in
          // the same position the in-process loop closed the message.
          if (event.message?.role !== "assistant") break;
          const full = extractAssistantText(event.message);
          const unstreamed = full.startsWith(streamedText) ? full.slice(streamedText.length) : full;
          if (unstreamed) {
            this.notify(entry.id, {
              sessionUpdate: "agent_message_chunk",
              content: acpText(unstreamed),
            });
          }
          streamedText = "";

          // Spend accounting. `Jobs.InputTokens`/`CostUsd` are accumulated by the Processor from
          // `message.usage`, so a session that reports nothing here silently stops counting
          // against its budget — a governance control that fails open, which is exactly why this
          // had to land before ACP could be anyone's default.
          const usage = event.message.usage;
          if (usage) {
            const tokens: AcpTokenUsage = {
              inputTokens: usage.inputTokens,
              outputTokens: usage.outputTokens,
              cacheReadTokens: usage.cacheReadTokens,
              cacheWriteTokens: usage.cacheWriteTokens,
            };
            this.notify(entry.id, {
              sessionUpdate: "usage_update",
              // Standard fields carry the context window; the token split has no standard home,
              // so it rides under our `_meta` namespace. An agent that sends only the standard
              // fields still gets its context usage rendered.
              used: lastContext.used || usage.inputTokens,
              size: lastContext.window || this.model?.contextWindow || 0,
              _meta: writeOrchestraUsage({
                tokens,
                recentIncludedCount: lastContext.recentIncludedCount,
              }),
            });
          }
          break;
        }

        case "context_compose":
          // Remembered rather than forwarded on its own: ACP's usage_update carries context and
          // spend together, and emitting one per compose would put an update on the wire for
          // every step of every turn.
          lastContext = {
            used: event.estimatedInputTokens,
            window: event.contextWindow,
            recentIncludedCount: event.recentIncludedCount,
          };
          break;

        case "tool_execution_start":
          this.notify(entry.id, {
            sessionUpdate: "tool_call",
            toolCallId: event.toolCallId,
            title: event.toolName,
            status: "in_progress",
            rawInput: event.args,
          });
          break;

        case "tool_execution_update":
          this.notify(entry.id, {
            sessionUpdate: "tool_call_update",
            toolCallId: event.toolCallId,
            status: "in_progress",
            content: [{ type: "content", content: acpText(event.output) }],
          });
          break;

        case "tool_execution_end":
          this.notify(entry.id, {
            sessionUpdate: "tool_call_update",
            toolCallId: event.toolCallId,
            title: event.toolName,
            status: event.isError ? "failed" : "completed",
            content: [{ type: "content", content: acpText(event.result) }],
          });
          break;

        case "agent_end":
          // Captured, not forwarded. ACP carries a turn's outcome in the
          // `session/prompt` *reply*, not in an update — so this is read below when
          // answering the request, and there is deliberately no "agent_end update".
          this.lastTurn = {
            hitStepLimit: event.hitStepLimit === true,
            isError: event.isError,
            error: event.error,
          };
          break;

        default:
          // message_end, turn_start/turn_end and the context.* family have no ACP
          // equivalent. They are NOT smuggled through as custom updates: the client
          // reconstructs the assistant message from its chunks, which is the only path
          // that also works for an agent that is not ours. Inventing a private update
          // here would make parity pass while proving nothing.
          break;
      }
    });
  }
}

export { extractAssistantText };

/**
 * Run the server over stdio.
 *
 * **stdout is the protocol channel.** A stray `console.log` anywhere in the agent path
 * corrupts the frame stream, and the failure presents as a protocol bug rather than a
 * logging bug. Rather than rely on an audit staying true, the real stdout handle is
 * captured here and `process.stdout.write` is then pointed at stderr — so anything that
 * writes to stdout later, including a dependency we do not control, lands in the logs
 * instead of in the frame stream.
 */
export async function serveAcpOverStdio(
  options: Omit<AcpServerOptions, "write" | "log"> & { log?: (m: string) => void },
): Promise<number> {
  const realWrite = process.stdout.write.bind(process.stdout);
  const log = options.log ?? ((m: string) => process.stderr.write(`[acp] ${m}\n`));

  process.stdout.write = ((chunk: unknown, ...rest: unknown[]) => {
    process.stderr.write(chunk as string);
    const cb = rest.find((r) => typeof r === "function") as (() => void) | undefined;
    cb?.();
    return true;
  }) as typeof process.stdout.write;

  const server = new AcpServer({ ...options, log, write: (frame) => realWrite(frame) });
  const decoder = new NdjsonDecoder();

  // Serialize handling. Two prompts interleaved on one session would corrupt its
  // history, and JSON-RPC does not promise the client will wait.
  let queue: Promise<void> = Promise.resolve();
  const enqueue = (msg: JsonRpcMessage) => {
    queue = queue.then(() => server.handle(msg)).catch((err) => log(`handler error: ${err}`));
  };

  const drain = (results: ReturnType<NdjsonDecoder["push"]>) => {
    for (const result of results) {
      if (result.ok) enqueue(result.message);
      else log(`dropping malformed frame: ${result.error} (${result.line.slice(0, 200)})`);
    }
  };

  for await (const chunk of process.stdin) {
    drain(decoder.push(Buffer.from(chunk).toString("utf8")));
  }
  drain(decoder.flush());
  await queue;
  return 0;
}
