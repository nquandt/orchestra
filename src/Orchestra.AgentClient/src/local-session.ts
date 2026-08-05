import { join } from "node:path";
import { readFileSync } from "node:fs";
import { mkdirSync } from "node:fs";
import {
  AgentHarness,
  InProcessHarnessSink,
  QueueFollowUpSource,
  type AgentMode,
  type HarnessConfig,
  type HarnessEvent,
  type AgentDefinition,
} from "@orchestra/harness";
import { reduceHarnessEvent, applyHarnessEvents } from "./event-reducer.js";
import { rehydrateHistoryFromEvents } from "./resume.js";
import { SessionStore } from "./session-store.js";
import type {
  AgentSessionClient,
  HarnessStatus,
  LocalSessionOptions,
  TranscriptState,
} from "./transcript-types.js";

export interface RunnableSession extends AgentSessionClient {
  run(): Promise<number>;
  start(): Promise<void>;
  listModels(): Promise<string[]>;
  setModel(modelId: string): Promise<string>;
  /** Agent definitions discovered from `.orchestra/agents/` (repo) and `~/.orchestra/agents/` (user). */
  listAgentDefinitions(): AgentDefinition[];
  /** Swap the agent's tool set mid-session. History is kept. */
  setMode(mode: AgentMode): Promise<void>;
  readonly agentMode: AgentMode;
  readonly sessionId?: string;
  readonly sessionDir?: string;
  /** Reload persisted transcript (if available) into the in-memory transcript. */
  reloadFromDisk?(): Promise<void>;
}

export function createLocalSession(opts: LocalSessionOptions): RunnableSession {
  return new LocalSession(opts);
}

class LocalSession implements RunnableSession {
  readonly mode = "local" as const;
  private _status: HarnessStatus = "idle";
  private transcript: TranscriptState = { messages: [], status: "idle", currentTurnId: 0 };
  private harness?: AgentHarness;
  private sink = new InProcessHarnessSink();
  private followUp = new QueueFollowUpSource();
  private handlers = new Set<(event: HarnessEvent) => void>();
  private runPromise: Promise<number> | null = null;
  private readonly opts: LocalSessionOptions;
  private store?: SessionStore;

  constructor(opts: LocalSessionOptions) {
    this.opts = opts;
    this.sink.subscribe((event) => this.onEvent(event));
  }

  get sessionId(): string | undefined {
    return this.store?.id;
  }

  get sessionDir(): string | undefined {
    return this.store?.dir;
  }

  get status(): HarnessStatus {
    return this._status;
  }

  private onEvent(event: HarnessEvent): void {
    this.transcript = reduceHarnessEvent(this.transcript, event);
    this._status = this.transcript.status;
    this.store?.appendEvent(event);
    if (event.type === "agent.memory_snapshot") {
      this.store?.saveMemory(event.memory);
    }
    if (event.type === "harness.started") {
      this.store?.updateStatus("running", event.model);
    }
    if (this.opts.jsonEvents) {
      console.log(JSON.stringify(event));
    }
    this.opts.onEvent?.(event);
    for (const h of this.handlers) h(event);
  }

  subscribe(handler: (event: HarnessEvent) => void): () => void {
    this.handlers.add(handler);
    return () => this.handlers.delete(handler);
  }

  getTranscript(): TranscriptState {
    return this.transcript;
  }

  async submitFollowUp(text: string): Promise<void> {
    await this.sink.emit({
      type: "user.message",
      content: text,
      timestamp: Date.now(),
    });
    this.followUp.enqueue(text);
  }

  async listModels(): Promise<string[]> {
    if (!this.harness) throw new Error("Session not started");
    const models = await this.harness.listModels();
    return models.map((m) => m.id);
  }

  async setModel(modelId: string): Promise<string> {
    if (!this.harness) throw new Error("Session not started");
    return this.harness.setModel(modelId);
  }

  listAgentDefinitions(): AgentDefinition[] {
    if (!this.harness) throw new Error("Session not started");
    return this.harness.listAgentDefinitions();
  }

  async setMode(mode: AgentMode): Promise<void> {
    if (!this.harness) throw new Error("Session not started");
    await this.harness.setMode(mode);
  }

  get agentMode(): AgentMode {
    return this.harness?.agentMode ?? "agent";
  }

  async abort(): Promise<void> {
    this.followUp.cancel();
    await this.harness?.abort();
    if (this.runPromise) {
      try {
        await this.runPromise;
      } catch {
        // run() may reject on provider errors
      }
    }
    this._status = "stopped";
  }

  async reloadFromDisk(): Promise<void> {
    const dir = this.store?.dir;
    if (!dir) return;
    const events = this.store?.loadEvents() ?? [];
    if (events.length > 0) {
      this.transcript = applyHarnessEvents(events);
      this._status = this.transcript.status;
      return;
    }
    try {
      const transcriptPath = join(dir, "transcript.json");
      const raw = readFileSync(transcriptPath, "utf8");
      const parsed = JSON.parse(raw) as TranscriptState;
      this.transcript = parsed;
      this._status = parsed.status ?? "idle";
    } catch {
      // ignore if transcript.json not present
    }
  }

  dispose(): void {
    void this.shutdown("disposed");
  }

  private async shutdown(status: string): Promise<void> {
    await this.abort().catch(() => undefined);
    this.finalizeStore(status);
  }

  private finalizeStore(status: string): void {
    if (!this.store) return;
    this.store.finalize(this.transcript, status);
    this.store = undefined;
  }

  private buildConfig(): HarnessConfig {
    const cwd = this.opts.cwd ?? process.cwd();
    const scratchDir = this.opts.scratchDir ?? join(cwd, ".orchestra");
    const scriptScratchDir = join(scratchDir, "scripts");
    mkdirSync(scriptScratchDir, { recursive: true });

    const cfg: HarnessConfig = {
      mode: this.opts.mode ?? "interactive",
      cwd,
      scratchDir,
      scriptScratchDir,
      initialPrompt: this.opts.prompt,
      requestedModel: this.opts.model,
      promptTimeoutMs: 2_700_000,
      idleTimeoutMs: 300_000,
      waitingHumanTimeoutMs: 86_400_000,
      autonomousIdleMs: 5_000,
      autoContinueMax: 3,
      orcaAvailable: !!(process.env.ORCA_API_URL && (process.env.ORCA_TOKEN || process.env.AZURE_CLIENT_ID)),
      runtime: "local-tui",
      rateLimit: { maxRetries: 30, baseDelayMs: 8000, maxDelayMs: 90000 },
    };

    if (this.opts.maxFollowUps === 0) {
      cfg.idleTimeoutMs = 1;
      cfg.autonomousIdleMs = 1;
    }

    return cfg;
  }

  async start(): Promise<void> {
    if (this.runPromise) return;
    await this.bootHarness();
  }

  private async bootHarness(): Promise<void> {
    const cwd = this.opts.cwd ?? process.cwd();
    const persist = this.opts.persistSession !== false;
    if (persist) {
      this.store = new SessionStore({
        cwd,
        mode: this.opts.mode ?? "interactive",
        model: this.opts.model,
        sessionsRoot: this.opts.sessionsRoot,
        sessionId: this.opts.sessionId,
      });
    }

    let resumeHistory: HarnessConfig["resumeHistory"];
    let resumeMemory: HarnessConfig["resumeMemory"];
    if (this.store && this.opts.sessionId) {
      const events = this.store.loadEvents();
      if (events.length > 0) {
        this.transcript = applyHarnessEvents(events);
        this._status = this.transcript.status;
        resumeHistory = rehydrateHistoryFromEvents(events);
        resumeMemory = this.store.loadMemoryFromEvents(events) ?? undefined;
      }
    }

    const cfg = this.buildConfig();
    if (resumeHistory && resumeHistory.length > 0) {
      cfg.resumeHistory = resumeHistory;
      cfg.resumeTurnId = this.transcript.currentTurnId;
      cfg.resumeNeedsHuman = this.transcript.status === "needs_human";
      cfg.resumeMemory = resumeMemory;
    }

    this.harness = new AgentHarness(cfg, {
      followUp: this.followUp,
      sink: this.sink,
      callbacks: {
        onLog: (msg) => {
          this.store?.log("info", msg);
          if (this.opts.onEvent) return;
          if (!this.opts.jsonEvents) console.error(`[agent] ${msg}`);
        },
        onError: (msg) => {
          this.store?.log("error", msg);
          if (this.opts.onEvent) {
            this.onEvent({
              type: "harness.error",
              error: msg,
              timestamp: Date.now(),
            });
            return;
          }
          if (!this.opts.jsonEvents) console.error(`[agent] ERROR: ${msg}`);
        },
      },
    });
    this._status = "running";
    this.runPromise = this.harness
      .run()
      .then(() => {
        const needsHuman = this.sink.events.some((e) => e.type === "agent_end" && e.needsHuman);
        const code = needsHuman ? 2 : 0;
        this.finalizeStore(needsHuman ? "needs_human" : "completed");
        return code;
      })
      .catch((err) => {
        this._status = "error";
        const message = (err as Error).message ?? String(err);
        this.store?.log("error", message);
        this.onEvent({
          type: "harness.error",
          error: formatConnectionError(message),
          timestamp: Date.now(),
        });
        this.finalizeStore("error");
        if (message.includes("Foundry config not found")) return 2;
        if (message.includes("Rate limited") || message.includes("429")) return 3;
        return 1;
      });
  }

  async run(): Promise<number> {
    await this.start();
    return (await this.runPromise) ?? 1;
  }
}

function formatConnectionError(message: string): string {
  if (
    message.includes("Unable to connect") ||
    message.includes("ECONNREFUSED") ||
    message.includes("ENOTFOUND") ||
    message.includes("Cannot reach Azure Foundry")
  ) {
    return (
      `${message}\n\n` +
      "Cannot reach Azure AI Foundry. Check:\n" +
      "  • Run: orca agent login\n" +
      "  • Config: ~/.orca/azure-foundry.config.json (resourceId + projectId)\n" +
      "  • Network / VPN / firewall to *.services.ai.azure.com"
    );
  }
  if (message.includes("Foundry config not found")) {
    return `${message}\n\nRun: orca agent login`;
  }
  return message;
}
