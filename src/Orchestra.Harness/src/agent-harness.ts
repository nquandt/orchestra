import {
  createSession,
  resolveModel,
  FoundryClient,
  loadFoundryConfig,
  RateLimitError,
  buildTools,
  type AgentSession,
  type AgentEvent,
  type ModelInfo,
  type ModelProvider,
} from "@orchestra/agent";
import {
  announcedMoreWork,
  buildAutoContinueMessage,
  buildStepLimitContinueMessage,
  recordToolDeliverable,
  shouldAutoContinuePrompt,
  type DeliverableContext,
} from "./deliverables.js";
import { QueueFollowUpSource } from "./follow-up-queue.js";
import { buildPrompt, resolveIdleTimeoutMs } from "./prompt-directives.js";
import { resolveSystemPrompt } from "./system-prompt.js";
import {
  applyAgentDefinitionPrompt,
  loadAgentDefinitions,
  resolveAgentDefinition,
  type AgentDefinition,
  type AgentDefinitionWarning,
} from "./agent-definitions.js";
import {
  createStreamState,
  flushAllStreams,
  scheduleTextFlush,
  scheduleToolFlush,
  type StreamState,
} from "./stream-throttle.js";
import {
  classifyTurnOutcome,
  extractAssistantText,
  formatToolChunk,
} from "./turn-outcome.js";
import type {
  AgentHarnessOptions,
  HarnessConfig,
  HarnessEvent,
  HarnessSink,
  SessionStats,
} from "./types.js";

export class AgentHarness {
  private readonly cfg: HarnessConfig;
  private readonly followUp: AgentHarnessOptions["followUp"];
  private readonly sink: HarnessSink;
  private readonly callbacks: AgentHarnessOptions["callbacks"];
  private readonly modelProvider?: ModelProvider;
  private readonly injectedModel?: ModelInfo;

  private session?: AgentSession;
  private startTime = Date.now();
  private stream = createStreamState();
  private currentTurnId = 0;
  private toolCallsThisTurn = 0;
  private agentEnded = false;
  private lastAssistantText = "";
  private bestAssistantText = "";
  private lastTurnNeedsHuman = false;
  private hitStepLimitThisTurn = false;
  private timedOut = false;
  private aborted = false;
  private turnRateLimitWaitMs = 0;
  private currentToolArgs: Record<string, unknown> = {};
  private client?: ModelProvider;
  private agentDefsCache?: { definitions: AgentDefinition[]; warnings: AgentDefinitionWarning[] };
  /** Base (profile) system prompt, before any agent-definition append/override. */
  private baseSystemPrompt = "";

  private stats: SessionStats = {
    orcaTaskCreates: 0,
    orcaRuns: 0,
    filesWritten: 0,
    scratchFilesWritten: 0,
    turnCount: 0,
  };

  constructor(cfg: HarnessConfig, options: AgentHarnessOptions) {
    this.cfg = cfg;
    this.followUp = options.followUp;
    this.sink = options.sink;
    this.callbacks = options.callbacks ?? {};
    this.modelProvider = options.modelProvider;
    this.injectedModel = options.model;
  }

  get deliverableContext(): DeliverableContext {
    return {
      cfg: this.cfg,
      stats: this.stats,
      lastAssistantText: this.lastAssistantText,
      lastTurnNeedsHuman: this.lastTurnNeedsHuman,
    };
  }

  /** Longest meaningful assistant reply this session — used for commit/PR text. */
  get assistantSummary(): string {
    return this.bestAssistantText;
  }

  private log(msg: string): void {
    this.callbacks?.onLog?.(msg);
  }

  private logError(msg: string, err?: unknown): void {
    this.callbacks?.onError?.(msg, err);
  }

  async abort(): Promise<void> {
    this.aborted = true;
    this.followUp.cancel?.();
    try {
      await this.session?.abort();
    } catch {}
  }

  async listModels(): Promise<Awaited<ReturnType<ModelProvider["listModels"]>>> {
    if (!this.client) throw new Error("Session not started");
    return this.client.listModels();
  }

  /** Agent definitions discovered from `.orchestra/agents/` (repo) and `~/.orchestra/agents/` (user). */
  listAgentDefinitions(): AgentDefinition[] {
    return this.loadAgentDefs().definitions;
  }

  private loadAgentDefs(): { definitions: AgentDefinition[]; warnings: AgentDefinitionWarning[] } {
    if (!this.agentDefsCache) {
      this.agentDefsCache = loadAgentDefinitions(this.cfg.cwd);
      for (const w of this.agentDefsCache.warnings) {
        this.log(`agent definition skipped (${w.filePath}): ${w.message}`);
      }
    }
    return this.agentDefsCache;
  }

  /**
   * Resolve `idOrAgentId` at usage time (spec/openspecs/agent-definitions.md — Q-05):
   * checked against agent definitions first, then raw deployments. No load-time
   * validation of an agent definition's `model` field — only here.
   */
  private async resolveModelOrAgent(
    idOrAgentId: string,
  ): Promise<{ model: ModelInfo; agentDef?: AgentDefinition }> {
    if (!this.client) throw new Error("Session not started");
    const { definitions } = this.loadAgentDefs();
    const agentDef = resolveAgentDefinition(definitions, idOrAgentId);
    const models = await this.client.listModels();
    if (agentDef) {
      const model = models.find((m) => m.id === agentDef.model);
      if (!model) {
        throw new Error(
          `Agent "${agentDef.id}" (${agentDef.sourcePath}) references unknown model "${agentDef.model}". ` +
            `Available: ${models.map((m) => m.id).join(", ")}`,
        );
      }
      return { model, agentDef };
    }
    const model = models.find((m) => m.id === idOrAgentId);
    if (!model) {
      const agentIds = definitions.map((d) => d.id).join(", ") || "none";
      throw new Error(
        `Unknown model or agent "${idOrAgentId}". Available models: ${models.map((m) => m.id).join(", ")}; agents: ${agentIds}`,
      );
    }
    return { model };
  }

  async setModel(idOrAgentId: string): Promise<string> {
    if (!this.session || !this.client) throw new Error("Session not started");
    const { model, agentDef } = await this.resolveModelOrAgent(idOrAgentId);
    this.session.setModel(model);
    this.session.setSystemPrompt(
      agentDef ? applyAgentDefinitionPrompt(this.baseSystemPrompt, agentDef) : this.baseSystemPrompt,
    );
    this.cfg.requestedModel = idOrAgentId;
    const label = agentDef ? `${agentDef.name} (${model.publisher}/${model.id})` : `${model.publisher}/${model.id}`;
    await this.sink.emit({
      type: "harness.model_changed",
      model: label,
      timestamp: Date.now(),
    });
    return label;
  }

  private async safeRunTurn(startPrompt: () => Promise<unknown>, label: string): Promise<boolean> {
    try {
      return await this.runTurn(startPrompt, label);
    } catch (err) {
      if (err instanceof RateLimitError) throw err;
      const msg = (err as Error).message ?? String(err);
      this.log(`${label} failed: ${msg}`);
      this.lastTurnNeedsHuman = true;
      await this.sink.emit({
        type: "agent_end",
        turnCount: this.currentTurnId,
        messageCount: 0,
        needsHuman: true,
        autonomousExit: false,
        prematureStop: false,
        reason: msg,
        source: "none",
        hasError: true,
        error: msg,
      });
      return false;
    }
  }

  private async runTurn(startPrompt: () => Promise<unknown>, label: string): Promise<boolean> {
    this.agentEnded = false;
    const rateLimitWaitAtStart = this.turnRateLimitWaitMs;
    const startedAt = Date.now();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let settled = false;
    const run = Promise.resolve().then(startPrompt);
    run.catch(() => {});
    const timeout = new Promise<never>((_, reject) => {
      const check = () => {
        if (settled) return;
        const rateLimitWait = this.turnRateLimitWaitMs - rateLimitWaitAtStart;
        const activeMs = Date.now() - startedAt - rateLimitWait;
        if (activeMs >= this.cfg.promptTimeoutMs) {
          reject(new Error(`${label} timeout after ${this.cfg.promptTimeoutMs}ms`));
          return;
        }
        const remaining = this.cfg.promptTimeoutMs - activeMs;
        timer = setTimeout(check, Math.min(1000, remaining));
      };
      check();
    });
    try {
      await Promise.race([run, timeout]);
      settled = true;
      return true;
    } catch (err) {
      settled = true;
      if (err instanceof RateLimitError) throw err;
      if (String((err as { message?: string })?.message ?? "").includes("timeout")) {
        this.logError(`${label} exceeded ${this.cfg.promptTimeoutMs}ms — aborting agent`);
        try {
          await this.session?.abort();
        } catch (e) {
          this.logError("abort after timeout failed", e);
        }
        await flushAllStreams(this.sink, this.stream);
        this.lastTurnNeedsHuman = true;
        this.timedOut = true;
        await this.sink.emit({
          type: "harness.prompt_timeout",
          label,
          timeoutMs: this.cfg.promptTimeoutMs,
          timestamp: Date.now(),
        });
        return false;
      }
      throw err;
    } finally {
      settled = true;
      if (timer) clearTimeout(timer);
    }
  }

  private subscribeToSession(): void {
    this.session!.subscribe(async (event: AgentEvent) => {
      if (this.agentEnded) return;

      switch (event.type) {
        case "turn_start":
          await flushAllStreams(this.sink, this.stream);
          this.currentTurnId++;
          this.stream.currentTurnId = this.currentTurnId;
          this.toolCallsThisTurn = 0;
          this.stream.assistantModel = "";
          await this.sink.emit({
            type: "turn_start",
            turnId: this.currentTurnId,
            timestamp: Date.now(),
          });
          break;

        case "turn_end":
          await flushAllStreams(this.sink, this.stream);
          await this.sink.emit({
            type: "turn_end",
            turnId: this.currentTurnId,
            timestamp: Date.now(),
          });
          break;

        case "message_update": {
          const ame = event.assistantMessageEvent;
          if (!ame) break;
          const m = ame.partial?.model || event.message?.model;
          if (m) this.stream.assistantModel = m;
          if (ame.type === "text_delta" && ame.delta) {
            this.stream.pendingTextDelta += ame.delta;
            scheduleTextFlush(this.sink, this.stream);
          }
          break;
        }

        case "context_compose":
          await this.sink.emit({
            type: "context_compose",
            turnId: this.currentTurnId,
            recentIncludedCount: event.recentIncludedCount,
            thresholdUsed: event.thresholdUsed,
            estimatedInputTokens: event.estimatedInputTokens,
            contextWindow: event.contextWindow,
            timestamp: Date.now(),
          });
          break;

        case "context_compress_start":
          await this.sink.emit({
            type: "context_compress_start",
            turnId: this.currentTurnId,
            timestamp: Date.now(),
          });
          break;

        case "context_compress_end":
          await this.sink.emit({
            type: "context_compress_end",
            turnId: this.currentTurnId,
            newSummaryLength: event.newSummaryLength,
            messagesFolded: event.messagesFolded,
            timestamp: Date.now(),
          });
          break;

        case "context_retry":
          await this.sink.emit({
            type: "context_retry",
            turnId: this.currentTurnId,
            reason: event.reason,
            attempt: event.attempt,
            maxAttempts: event.maxAttempts,
            timestamp: Date.now(),
          });
          break;

        case "memory_snapshot":
          await this.sink.emit({
            type: "agent.memory_snapshot",
            turnId: this.currentTurnId,
            memory: event.memory,
            timestamp: Date.now(),
          });
          break;

        case "message_end":

          await flushAllStreams(this.sink, this.stream);
          if (event.message?.role === "assistant") {
            this.lastAssistantText = extractAssistantText(event.message);
            if (this.lastAssistantText?.trim()) {
              const candidate = this.lastAssistantText.trim();
              // Keep the longest assistant reply — final turns are often terse ("Done.").
              if (candidate.length > this.bestAssistantText.length) {
                this.bestAssistantText = candidate;
              }
            }
            await this.sink.emit({
              type: "message_end",
              turnId: this.currentTurnId,
              message: event.message,
            });
          }
          break;

        case "tool_execution_start":
          await flushAllStreams(this.sink, this.stream);
          this.toolCallsThisTurn++;
          this.stream.currentToolCallId = event.toolCallId;
          this.stream.currentToolName = event.toolName;
          this.currentToolArgs = event.args ?? {};
          this.stream.pendingToolOutput = "";
          await this.sink.emit({
            type: "tool_execution_start",
            turnId: this.currentTurnId,
            toolCallId: event.toolCallId,
            toolName: event.toolName,
            args: this.currentToolArgs,
            timestamp: Date.now(),
          });
          break;

        case "tool_execution_update":
          this.stream.pendingToolOutput += formatToolChunk(event.output);
          scheduleToolFlush(this.sink, this.stream);
          break;

        case "tool_execution_end": {
          await flushAllStreams(this.sink, this.stream);
          const streamed = formatToolChunk(this.stream.pendingToolOutput);
          const resultText = streamed || formatToolChunk(event.result);
          this.stream.pendingToolOutput = "";
          recordToolDeliverable(
            this.deliverableContext,
            this.stream.currentToolName,
            this.currentToolArgs,
            resultText,
          );
          await this.sink.emit({
            type: "tool_execution_end",
            turnId: this.currentTurnId,
            toolCallId: event.toolCallId || this.stream.currentToolCallId,
            toolName: event.toolName || this.stream.currentToolName,
            result: resultText,
            isError: event.isError || false,
            timestamp: Date.now(),
          });
          this.stream.currentToolName = "";
          this.stream.currentToolCallId = "";
          break;
        }

        case "agent_end": {
          await flushAllStreams(this.sink, this.stream);
          this.agentEnded = true;
          this.stats.turnCount = this.currentTurnId;
          const outcome = classifyTurnOutcome({
            lastAssistantText: this.lastAssistantText,
            pendingHitlCount: 0,
            agentEndMessages: event.messages,
          });
          this.lastTurnNeedsHuman = outcome.needsHuman || this.timedOut;

          const hitStepLimit = event.hitStepLimit === true;
          const providerError = event.isError || (!!event.error && !hitStepLimit);
          if (hitStepLimit && this.cfg.mode === "autonomous" && !outcome.needsHuman) {
            this.hitStepLimitThisTurn = true;
            this.log(
              `Tool step limit reached (${this.cfg.maxSteps ?? 80} steps) — will auto-continue`,
            );
          } else if (providerError) {
            this.log(`Agent ended with error: ${event.error ?? "unknown"}`);
            this.lastTurnNeedsHuman = true;
          }

          const noDeliverables =
            this.stats.filesWritten === 0 &&
            this.stats.scratchFilesWritten === 0 &&
            this.stats.orcaTaskCreates === 0;
          const prematureStop =
            this.toolCallsThisTurn === 0 && noDeliverables && announcedMoreWork(this.lastAssistantText);

          const autonomousExit =
            this.cfg.mode === "autonomous"
            && !outcome.needsHuman
            && !providerError
            && !hitStepLimit
            && !prematureStop;

          await this.sink.emit({
            type: "agent_end",
            turnCount: this.currentTurnId,
            messageCount: event.messages?.length ?? 0,
            needsHuman: this.lastTurnNeedsHuman,
            autonomousExit,
            prematureStop,
            hitStepLimit,
            reason: outcome.reason,
            source: outcome.source,
            hasError: providerError,
            error: providerError ? event.error : hitStepLimit ? event.error : undefined,
          });

          await this.callbacks?.onAgentEnd?.({
            needsHuman: this.lastTurnNeedsHuman,
            prematureStop,
          });
          break;
        }

        default:
          break;
      }
    });
  }

  async run(): Promise<void> {
    this.startTime = Date.now();
    const client =
      this.modelProvider ??
      new FoundryClient({
        ...loadFoundryConfig(),
        rateLimit: {
          maxRetries: this.cfg.rateLimit.maxRetries,
          baseDelayMs: this.cfg.rateLimit.baseDelayMs,
          maxDelayMs: this.cfg.rateLimit.maxDelayMs,
          onRateLimited: async ({ attempt, delayMs, error }) => {
            this.turnRateLimitWaitMs += delayMs;
            this.log(`Rate limited — waiting ${Math.round(delayMs / 1000)}s (retry ${attempt})`);
            await this.sink.emit({
              type: "harness.rate_limited",
              attempt,
              delayMs,
              error,
              timestamp: Date.now(),
            });
            await this.cfg.rateLimit.onRateLimited?.({ attempt, delayMs, error });
          },
        },
      });

    this.client = client;
    const profile = this.cfg.runtime === "local-tui" ? "local-tui" : "worker";
    this.baseSystemPrompt = resolveSystemPrompt(this.cfg.cwd, this.cfg.mode, profile);

    let model: ModelInfo;
    let systemPrompt = this.baseSystemPrompt;
    if (this.injectedModel) {
      model = this.injectedModel;
    } else if (this.cfg.requestedModel) {
      const resolved = await this.resolveModelOrAgent(this.cfg.requestedModel);
      model = resolved.model;
      if (resolved.agentDef) systemPrompt = applyAgentDefinitionPrompt(this.baseSystemPrompt, resolved.agentDef);
    } else {
      model = (await resolveModel(undefined, client)).model;
    }

    const isResume = (this.cfg.resumeHistory?.length ?? 0) > 0;
    this.session = createSession({
      cwd: this.cfg.cwd,
      model,
      client,
      tools: buildTools(),
      systemPrompt,
      initialHistory: this.cfg.resumeHistory,
      initialMemory: this.cfg.resumeMemory,
      maxSteps: this.cfg.maxSteps,
    });
    this.subscribeToSession();

    if (isResume) {
      this.currentTurnId = this.cfg.resumeTurnId ?? 0;
      this.lastTurnNeedsHuman = this.cfg.resumeNeedsHuman ?? false;
      await this.sink.emit({
        type: "harness.resumed",
        model: `${model.publisher}/${model.id}`,
        restoredMessages: this.cfg.resumeHistory!.length,
        timestamp: Date.now(),
      });
    } else {
      await this.sink.emit({
        type: "harness.started",
        model: `${model.publisher}/${model.id}`,
        promptLength: this.cfg.initialPrompt.length,
        timestamp: Date.now(),
      });
    }

    const fullPrompt = buildPrompt(this.cfg, this.cfg.initialPrompt);
    const skipInitialTurn =
      (this.cfg.mode === "interactive" && !this.cfg.initialPrompt.trim()) || isResume;
    if (!skipInitialTurn) {
      await this.safeRunTurn(() => this.session!.prompt(fullPrompt), "Prompt");
    }

    let autoContinueAttempts = 0;
    let stepLimitRetries = 0;
    const stepLimitMax = this.cfg.stepLimitContinueMax ?? 3;

    while (
      this.cfg.mode === "autonomous" &&
      !this.lastTurnNeedsHuman &&
      !this.timedOut &&
      !this.aborted
    ) {
      let followUpText: string;
      let reason: "step_limit" | "premature_stop" | "incomplete_deliverable";

      if (this.hitStepLimitThisTurn && stepLimitRetries < stepLimitMax) {
        stepLimitRetries++;
        this.hitStepLimitThisTurn = false;
        this.agentEnded = false;
        this.lastAssistantText = "";
        followUpText = buildStepLimitContinueMessage(
          this.cfg,
          this.cfg.initialPrompt,
          this.cfg.maxSteps ?? 80,
        );
        reason = "step_limit";
      } else if (
        autoContinueAttempts < this.cfg.autoContinueMax &&
        shouldAutoContinuePrompt(this.deliverableContext, this.cfg.initialPrompt)
      ) {
        autoContinueAttempts++;
        const prematureStop =
          this.toolCallsThisTurn === 0 && announcedMoreWork(this.lastAssistantText);
        this.agentEnded = false;
        this.lastAssistantText = "";
        followUpText = prematureStop
          ? "Continue — carry out the steps you just described, then complete the request."
          : buildAutoContinueMessage(this.cfg, this.cfg.initialPrompt);
        reason = prematureStop ? "premature_stop" : "incomplete_deliverable";
      } else {
        break;
      }

      await this.sink.emit({
        type: "user.message",
        content: followUpText,
        autoContinue: true,
        timestamp: Date.now(),
      });
      await this.sink.emit({
        type: "harness.auto_continue",
        attempt: reason === "step_limit" ? stepLimitRetries : autoContinueAttempts,
        reason,
        stats: { ...this.stats },
        timestamp: Date.now(),
      });

      const turnsBefore = this.currentTurnId;
      await this.safeRunTurn(() => this.session!.prompt(followUpText), "Auto-continue");
      if (this.currentTurnId === turnsBefore) break;
    }

    const maxRuntime = this.cfg.maxRuntimeMs ?? 0;
    while (!this.aborted) {
      if (maxRuntime > 0 && Date.now() - this.startTime >= maxRuntime - 5000) break;

      const idleMs = resolveIdleTimeoutMs(this.cfg, this.lastTurnNeedsHuman);
      const item = await this.followUp.waitForFollowUp(idleMs);
      if (!item) break;
      const next = typeof item === "string" ? item : item.text;
      const origin = typeof item === "string" ? undefined : item.origin;

      this.agentEnded = false;
      this.lastTurnNeedsHuman = false;
      this.hitStepLimitThisTurn = false;
      this.timedOut = false;
      this.lastAssistantText = "";

      if (!(this.followUp instanceof QueueFollowUpSource)) {
        await this.sink.emit({
          type: "user.message",
          content: next,
          origin,
          timestamp: Date.now(),
        });
      }
      await this.sink.emit({
        type: "harness.follow_up",
        textLength: next.length,
        timestamp: Date.now(),
      });

      await this.safeRunTurn(() => this.session!.prompt(next), "Follow-up");
    }

    try {
      await this.session?.abort();
    } catch {}
    await flushAllStreams(this.sink, this.stream);
    await this.sink.emit({
      type: "harness.stopped",
      reason: this.aborted ? "aborted" : "completed",
      success: !this.aborted,
      timestamp: Date.now(),
    });
  }
}

export { QueueFollowUpSource };
