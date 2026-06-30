/**
 * Main worker orchestration: create the pi session, subscribe to its event
 * stream, run the initial prompt, then the auto-continue and idle follow-up
 * loops. Entry point is runWorker(ctx), called after bootstrap.
 */

import {
  createAgentSession,
  SessionManager,
  AuthStorage,
  ModelRegistry,
} from "@earendil-works/pi-coding-agent";
import { existsSync } from "node:fs";
import type { WorkerContext } from "./context.js";
import { redactSecrets } from "./logging.js";
import { formatLine } from "./logging.js";
import { resolveIdleTimeoutMs } from "./config.js";
import { buildPrompt } from "./prompt-directives.js";
import { connectServiceBus, cleanup } from "./service-bus.js";
import { handleExtensionUiRequest, logContinuationTaskHint, waitForFollowUp } from "./hitl.js";
import {
  classifyTurnOutcome,
  extractAssistantText,
  formatToolChunk,
} from "./turn-outcome.js";
import {
  announcedMoreWork,
  buildAutoContinueMessage,
  recordToolDeliverable,
  shouldAutoContinuePrompt,
} from "./deliverables.js";
import { flushAllStreams, scheduleTextFlush, scheduleToolFlush } from "./stream-throttle.js";
import {
  buildHandoffObject,
  pushBranchIfChanged,
  postTaskNoteIfNeeded,
  writeHandoffFile,
} from "./git-handoff.js";
import type { ModelInfo, PiEvent } from "./types.js";

/**
 * Run a single agent turn with a wall-clock cap. On timeout we ABORT the live
 * session (instead of abandoning a still-running prompt) and mark the turn as
 * needing a human, so the job pauses for follow-up rather than hard-failing.
 * Returns true if the turn finished on its own, false if it was timed out.
 */
async function runTurn(
  ctx: WorkerContext,
  startPrompt: () => Promise<unknown>,
  label: string,
): Promise<boolean> {
  let timer: NodeJS.Timeout;
  const run = Promise.resolve().then(startPrompt);
  run.catch(() => {}); // swallow late rejection if the race already settled (e.g. after abort)
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error(`${label} timeout after ${ctx.cfg.promptTimeoutMs}ms`)),
      ctx.cfg.promptTimeoutMs,
    );
  });
  try {
    await Promise.race([run, timeout]);
    return true;
  } catch (err) {
    if (String((err as { message?: string })?.message ?? "").includes("timeout")) {
      ctx.logError(
        `${label} exceeded ${ctx.cfg.promptTimeoutMs}ms — aborting agent (job will pause, not fail)`,
      );
      try {
        await ctx.session?.abort();
      } catch (e) {
        ctx.logError("abort after timeout failed", e);
      }
      await flushAllStreams(ctx);
      ctx.lastTurnNeedsHuman = true;
      ctx.timedOut = true;
      await ctx.emit("worker.prompt_timeout", {
        type: "worker.prompt_timeout",
        jobId: ctx.cfg.jobId,
        label,
        timeoutMs: ctx.cfg.promptTimeoutMs,
      });
      return false;
    }
    throw err; // genuine error — let the outer handler fail the job
  } finally {
    clearTimeout(timer!);
  }
}

/**
 * Idempotent graceful drain: abort the agent, flush streams, push the branch,
 * write/emit the handoff, then exit. Used by the worker hard-timeout and the
 * normal completion path so neither one loses work or skips the handoff.
 */
async function gracefulShutdown(ctx: WorkerContext, reason: string, exitCode: number): Promise<void> {
  if (ctx.shuttingDown) return;
  ctx.shuttingDown = true;
  ctx.log(`Graceful shutdown (${reason})`);
  try {
    await ctx.session?.abort();
  } catch {}
  try {
    await flushAllStreams(ctx);
  } catch {}
  try {
    await pushBranchIfChanged(ctx, reason);
  } catch (e) {
    ctx.logError(`shutdown push failed (${reason})`, e);
  }
  try {
    const handoff = buildHandoffObject(ctx);
    writeHandoffFile(ctx, handoff);
    await postTaskNoteIfNeeded(ctx, handoff);
    await ctx.emit("job.handoff", { type: "job.handoff", ...handoff });
    await ctx.emit("worker.completed", { type: "worker.completed", jobId: ctx.cfg.jobId, handoff });
  } catch (e) {
    ctx.logError(`shutdown handoff failed (${reason})`, e);
  }
  await cleanup(ctx, exitCode);
}

/** Wire the pi session event stream to the event feed + worker bookkeeping. */
function subscribeToSession(ctx: WorkerContext): void {
  ctx.session!.subscribe(async (event: PiEvent) => {
    if (ctx.agentEnded) return;
    ctx.eventCount++;
    console.log(formatLine(ctx.startTime, `← pi #${ctx.eventCount}: ${event.type}`));

    switch (event.type) {
      case "turn_start":
        await flushAllStreams(ctx);
        ctx.currentTurnId++;
        ctx.toolCallsThisTurn = 0;
        ctx.assistantModel = "";
        await ctx.emit("turn_start", {
          type: "turn_start",
          turnId: ctx.currentTurnId,
          timestamp: Date.now(),
        });
        break;

      case "turn_end":
        await flushAllStreams(ctx);
        await ctx.emit("turn_end", {
          type: "turn_end",
          turnId: ctx.currentTurnId,
          timestamp: Date.now(),
        });
        break;

      case "message_update": {
        const ame = event.assistantMessageEvent;
        if (!ame) break;
        const m = ame.partial?.model || event.message?.model;
        if (m) ctx.assistantModel = m;
        if (ame.type === "text_delta" && ame.delta) {
          ctx.pendingTextDelta += ame.delta;
          scheduleTextFlush(ctx);
        }
        break;
      }

      case "message_end":
        await flushAllStreams(ctx);
        if (event.message?.role === "assistant") {
          ctx.lastAssistantText = extractAssistantText(event.message);
          if (ctx.lastAssistantText && ctx.lastAssistantText.trim())
            ctx.bestAssistantText = ctx.lastAssistantText;
          await ctx.emit("message_end", {
            type: "message_end",
            turnId: ctx.currentTurnId,
            message: event.message,
          });
        }
        break;

      case "extension_ui_request":
        await handleExtensionUiRequest(ctx, event);
        break;

      case "tool_execution_start":
        await flushAllStreams(ctx);
        ctx.toolCallsThisTurn++;
        ctx.currentToolCallId = event.toolCallId || `tool-${ctx.eventCount}`;
        ctx.currentToolName = event.toolName || event.tool?.name || event.name || "unknown";
        ctx.currentToolArgs = event.args ?? event.tool?.input ?? {};
        ctx.pendingToolOutput = "";
        await ctx.emit("tool_execution_start", {
          type: "tool_execution_start",
          turnId: ctx.currentTurnId,
          toolCallId: ctx.currentToolCallId,
          toolName: ctx.currentToolName,
          args: ctx.currentToolArgs,
          timestamp: Date.now(),
        });
        break;

      case "tool_execution_update":
        ctx.pendingToolOutput += formatToolChunk(event.partialResult ?? event.output ?? event.data);
        scheduleToolFlush(ctx);
        break;

      case "tool_execution_end": {
        await flushAllStreams(ctx);
        const streamed = formatToolChunk(ctx.pendingToolOutput);
        const resultText =
          streamed || formatToolChunk(event.result) || formatToolChunk(event.output);
        ctx.pendingToolOutput = "";
        recordToolDeliverable(ctx, ctx.currentToolName, ctx.currentToolArgs, resultText);
        await ctx.emit("tool_execution_end", {
          type: "tool_execution_end",
          turnId: ctx.currentTurnId,
          toolCallId: event.toolCallId || ctx.currentToolCallId,
          toolName: event.toolName || ctx.currentToolName,
          result: resultText,
          isError: event.isError || false,
          timestamp: Date.now(),
        });
        ctx.currentToolName = "";
        ctx.currentToolCallId = "";
        break;
      }

      case "agent_end": {
        await flushAllStreams(ctx);
        ctx.agentEnded = true;
        ctx.stats.turnCount = ctx.currentTurnId;
        const outcome = classifyTurnOutcome({
          lastAssistantText: ctx.lastAssistantText,
          pendingHitlCount: ctx.pendingHitl.size,
          agentEndMessages: event.messages,
        });
        // Don't let an abort-triggered agent_end downgrade a pause we set on timeout.
        ctx.lastTurnNeedsHuman = outcome.needsHuman || ctx.timedOut;
        if (outcome.needsHuman) logContinuationTaskHint(ctx, outcome.reason);

        // Check if the agent ended due to a recoverable error (e.g. 429, rate limit).
        const hasError = event.error || event.isError;
        if (hasError) {
          ctx.log(
            `Agent ended with error: ${event.error || event.errorMessage || "unknown"}. Treating as needs-human to allow retry/follow-up.`,
          );
          ctx.lastTurnNeedsHuman = true;
        }

        // Premature stop: the final turn made no tool calls yet the agent
        // announced more work, and nothing has been delivered. Not a clean
        // autonomous completion — the auto-continue loop will re-prompt.
        const noDeliverables =
          ctx.stats.filesWritten === 0 &&
          ctx.stats.scratchFilesWritten === 0 &&
          ctx.stats.orcaTaskCreates === 0;
        const prematureStop =
          ctx.toolCallsThisTurn === 0 && noDeliverables && announcedMoreWork(ctx.lastAssistantText);

        const autonomousExit =
          ctx.cfg.autonomousMode && !outcome.needsHuman && !hasError && !prematureStop;
        if (autonomousExit) {
          ctx.log(
            `Autonomous turn complete — exiting after ${ctx.cfg.jobAutonomousIdleMs}ms idle grace`,
          );
        } else if (prematureStop) {
          ctx.log("Agent stopped after announcing more work with no tool call — premature stop, will auto-continue");
        }
        await ctx.emit("agent_end", {
          type: "agent_end",
          turnCount: ctx.currentTurnId,
          messageCount: event.messages?.length ?? 0,
          needsHuman: ctx.lastTurnNeedsHuman,
          autonomousExit,
          prematureStop,
          reason: outcome.reason,
          source: outcome.source,
          hasError,
          error: hasError ? event.error || event.errorMessage : undefined,
        });
        await pushBranchIfChanged(ctx, "agent_end");
        break;
      }

      default:
        if (event.type?.includes?.("extension_ui")) {
          await handleExtensionUiRequest(ctx, event);
        }
        break;
    }
  });
}

export async function runWorker(ctx: WorkerContext): Promise<void> {
  const { cfg } = ctx;

  ctx.log(`Job ${cfg.jobId} starting`);
  ctx.log(`Prompt: ${cfg.prompt.length} chars`);
  ctx.log(`Repo dir: ${cfg.repoDir}`);
  ctx.log(`Scratch dir: ${cfg.scratchDir} (scripts → ${cfg.scriptScratchDir})`);
  if (process.env.ORCA_API_URL && process.env.ORCA_TOKEN) {
    ctx.log(`Orca CLI: /usr/local/bin/orca (project=${process.env.ORCA_PROJECT_ID || "none"})`);
  }
  ctx.log(`Service Bus: ${cfg.sbEnabled ? "enabled" : "DISABLED (stdout only)"}`);

  setTimeout(() => {
    ctx.logError(`Worker hard timeout after ${cfg.workerTimeoutMs}ms — draining gracefully`);
    void gracefulShutdown(ctx, "worker hard timeout", 0);
  }, cfg.workerTimeoutMs).unref();

  try {
    await connectServiceBus(ctx);

    if (process.env.REPO_URL && !existsSync(`${cfg.repoDir}/.git`)) {
      const err = `No git repository at ${cfg.repoDir}. Check worker logs for clone/fetch errors.`;
      ctx.logError(err);
      await ctx.emit("worker.error", {
        type: "worker.error",
        jobId: cfg.jobId,
        error: err,
        phase: "startup",
      });
      await cleanup(ctx, 1);
    }

    ctx.log("Creating pi agent session...");
    const authStorage = AuthStorage.create();
    const modelRegistry = ModelRegistry.create(authStorage);

    const result = await createAgentSession({
      sessionManager: SessionManager.inMemory(),
      cwd: cfg.repoDir,
      authStorage,
      modelRegistry,
    });
    ctx.session = result.session;

    const available: ModelInfo[] = await modelRegistry.getAvailable();
    ctx.log(`Available models: ${available.map((m) => `${m.provider}/${m.id}`).join(", ") || "none"}`);

    const requestedModel = cfg.requestedModel;
    const foundryModel =
      available.find((m) => m.provider === "azure-foundry" && m.id === requestedModel) ??
      available.find((m) => m.provider === "azure-foundry") ??
      available[0];
    if (!foundryModel) throw new Error("No models available after extension load");

    ctx.log(`Setting model: ${foundryModel.provider}/${foundryModel.id} (requested: ${requestedModel})`);
    await ctx.session!.setModel(foundryModel);

    await ctx.emit("worker.started", {
      type: "worker.started",
      jobId: cfg.jobId,
      promptLength: cfg.prompt.length,
      model: `${foundryModel.provider}/${foundryModel.id}`,
    });

    ctx.log("Pi session created ✓");

    subscribeToSession(ctx);

    ctx.log("Running prompt...");
    const fullPrompt = buildPrompt(cfg, cfg.prompt);
    await runTurn(ctx, () => ctx.session!.prompt(fullPrompt), "Prompt");

    ctx.log("Prompt completed ✓");

    let autoContinueAttempts = 0;
    while (
      cfg.autonomousMode &&
      !ctx.lastTurnNeedsHuman &&
      !ctx.timedOut &&
      autoContinueAttempts < cfg.jobAutoContinueMax &&
      shouldAutoContinuePrompt(ctx, cfg.prompt)
    ) {
      autoContinueAttempts++;
      // The agent ended after announcing more work but emitting no tool call —
      // a premature stop. Respect its own plan with a light "continue" rather
      // than the heavy deliverable-demand block.
      const prematureStop = ctx.toolCallsThisTurn === 0 && announcedMoreWork(ctx.lastAssistantText);
      ctx.log(
        `Auto-continuing (${autoContinueAttempts}/${cfg.jobAutoContinueMax}) — ` +
          `${prematureStop ? "premature stop (announced more work, no tool call)" : "deliverable incomplete"} ` +
          `(orcaCreates=${ctx.stats.orcaTaskCreates}, files=${ctx.stats.filesWritten})`,
      );
      ctx.agentEnded = false;
      ctx.lastAssistantText = "";
      const followUpText = prematureStop
        ? "Continue — carry out the steps you just described, then complete the request."
        : buildAutoContinueMessage(cfg, cfg.prompt);
      await ctx.emit("user.message", {
        type: "user.message",
        content: followUpText,
        timestamp: Date.now(),
        autoContinue: true,
      });
      await ctx.emit("worker.auto_continue", {
        type: "worker.auto_continue",
        jobId: cfg.jobId,
        attempt: autoContinueAttempts,
        reason: prematureStop ? "premature_stop" : "incomplete_deliverable",
        stats: { ...ctx.stats },
      });
      // The agent is idle after agent_end — use prompt() to actually start a new
      // turn. followUp() only delivers a queued message to a *streaming* agent.
      const turnsBefore = ctx.currentTurnId;
      await runTurn(ctx, () => ctx.session!.prompt(followUpText), "Auto-continue");
      ctx.log("Auto-continue completed ✓");
      await pushBranchIfChanged(ctx, "auto_continue");

      // If the nudge produced no new turn, the agent is not re-engaging — stop
      // here instead of spinning through the remaining attempts in a tight loop
      // (each prompt() returns instantly, as in job 733525008b96).
      if (ctx.currentTurnId === turnsBefore) {
        ctx.log("Auto-continue produced no new turn — agent not re-engaging, stopping");
        break;
      }
    }

    // Stay alive for follow-up messages until idle timeout or worker timeout.
    while (Date.now() - ctx.startTime < cfg.workerTimeoutMs - 5000) {
      const idleMs = resolveIdleTimeoutMs(cfg, ctx.lastTurnNeedsHuman);
      ctx.log(
        `Idle — waiting for follow-up (${Math.round(idleMs / 1000)}s, needsHuman=${ctx.lastTurnNeedsHuman}, autonomous=${cfg.autonomousMode})...`,
      );
      const next = await waitForFollowUp(ctx, idleMs);
      if (!next) {
        ctx.log("Idle timeout — no follow-up received");
        break;
      }
      ctx.log(`Follow-up received (${next.length} chars)`);
      ctx.agentEnded = false;
      ctx.lastTurnNeedsHuman = false;
      ctx.timedOut = false;
      ctx.lastAssistantText = "";
      await ctx.emit("user.message", { type: "user.message", content: next, timestamp: Date.now() });
      await ctx.emit("worker.follow_up", {
        type: "worker.follow_up",
        jobId: cfg.jobId,
        textLength: next.length,
      });
      // Idle session — start a fresh turn with prompt(), not followUp().
      await runTurn(ctx, () => ctx.session!.prompt(next), "Follow-up");
      ctx.log("Follow-up completed ✓");
      await pushBranchIfChanged(ctx, "follow_up");
    }

    await gracefulShutdown(ctx, "worker exit", 0);
  } catch (err) {
    if (ctx.shuttingDown) {
      // Already draining via gracefulShutdown — don't double-emit a failure.
      await cleanup(ctx, 1);
    } else {
      ctx.logError("Worker failed", err);
      await pushBranchIfChanged(ctx, "worker error");
      await ctx.emit("worker.error", {
        type: "worker.error",
        jobId: cfg.jobId,
        error: redactSecrets((err as { message?: string })?.message ?? String(err)),
      });
      await ctx.emit("shim_event", { event: "pi_exit", code: 1, jobId: cfg.jobId });
      await cleanup(ctx, 1);
    }
  }
}
