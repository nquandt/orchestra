/**
 * Main worker orchestration: create the agent session, subscribe to its event
 * stream, run the initial prompt, then the auto-continue and idle follow-up
 * loops. Entry point is runWorker(ctx), called after bootstrap.
 */

import { createSession, resolveModel, FoundryClient, loadFoundryConfig, RateLimitError, buildTools } from "@orchestra/agent";
import { existsSync } from "node:fs";
import type { WorkerContext } from "./context.js";
import { redactSecrets } from "./logging.js";
import { formatLine } from "./logging.js";
import { resolveIdleTimeoutMs } from "./config.js";
import { buildPrompt } from "./prompt-directives.js";
import { connectServiceBus, cleanup } from "./service-bus.js";
import { logContinuationTaskHint, waitForFollowUp } from "./hitl.js";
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
import type { AgentEvent } from "./types.js";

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
  const rateLimitWaitAtStart = ctx.turnRateLimitWaitMs;
  const startedAt = Date.now();
  let timer: NodeJS.Timeout | undefined;
  let settled = false;
  const run = Promise.resolve().then(startPrompt);
  run.catch(() => {}); // swallow late rejection if the race already settled (e.g. after abort)
  const timeout = new Promise<never>((_, reject) => {
    const check = () => {
      if (settled) return;
      const rateLimitWait = ctx.turnRateLimitWaitMs - rateLimitWaitAtStart;
      const activeMs = Date.now() - startedAt - rateLimitWait;
      if (activeMs >= ctx.cfg.promptTimeoutMs) {
        reject(new Error(`${label} timeout after ${ctx.cfg.promptTimeoutMs}ms`));
        return;
      }
      const remaining = ctx.cfg.promptTimeoutMs - activeMs;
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
    if (err instanceof RateLimitError) throw err; // provider exhausted per-request retries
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
    settled = true;
    if (timer) clearTimeout(timer);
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
  ctx.shutdownReason = reason;
  ctx.shutdownSuccess = reason === "worker exit";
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

/** Wire the agent session event stream to the event feed + worker bookkeeping. */
function subscribeToSession(ctx: WorkerContext): void {
  ctx.session!.subscribe(async (event: AgentEvent) => {
    if (ctx.agentEnded) return;
    ctx.eventCount++;
    console.log(formatLine(ctx.startTime, `← agent #${ctx.eventCount}: ${event.type}`));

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

      case "tool_execution_start":
        await flushAllStreams(ctx);
        ctx.toolCallsThisTurn++;
        ctx.currentToolCallId = event.toolCallId;
        ctx.currentToolName = event.toolName;
        ctx.currentToolArgs = event.args ?? {};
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
        ctx.pendingToolOutput += formatToolChunk(event.output);
        scheduleToolFlush(ctx);
        break;

      case "tool_execution_end": {
        await flushAllStreams(ctx);
        const streamed = formatToolChunk(ctx.pendingToolOutput);
        const resultText = streamed || formatToolChunk(event.result);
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
          pendingHitlCount: 0,
          agentEndMessages: event.messages,
        });
        // Don't let an abort-triggered agent_end downgrade a pause we set on timeout.
        ctx.lastTurnNeedsHuman = outcome.needsHuman || ctx.timedOut;
        if (outcome.needsHuman) logContinuationTaskHint(ctx, outcome.reason);

        const hasError = event.isError || !!event.error;
        if (hasError) {
          ctx.log(`Agent ended with error: ${event.error ?? "unknown"}. Treating as needs-human to allow retry/follow-up.`);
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
          error: hasError ? event.error : undefined,
        });
        await pushBranchIfChanged(ctx, "agent_end");
        break;
      }

      default:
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
    void gracefulShutdown(ctx, "worker hard timeout", 1);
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

    ctx.log("Creating agent session...");
    const foundryCfg = loadFoundryConfig();
    const client = new FoundryClient({
      ...foundryCfg,
      rateLimit: {
        maxRetries: cfg.rateLimitMaxRetries,
        baseDelayMs: cfg.rateLimitBaseDelayMs,
        maxDelayMs: cfg.rateLimitMaxDelayMs,
        onRateLimited: async ({ attempt, delayMs, error }) => {
          ctx.turnRateLimitWaitMs += delayMs;
          ctx.log(
            `Rate limited (${error}) — waiting ${Math.round(delayMs / 1000)}s before retry ${attempt}/${cfg.rateLimitMaxRetries}`,
          );
          await ctx.emit("worker.rate_limited", {
            type: "worker.rate_limited",
            jobId: cfg.jobId,
            attempt,
            delayMs,
            error,
          });
        },
      },
    });
    const { model } = await resolveModel(cfg.requestedModel, client);
    ctx.log(`Available models resolved via Foundry discovery; using ${model.publisher}/${model.id} (requested: ${cfg.requestedModel})`);

    ctx.session = createSession({ cwd: cfg.repoDir, model, client, tools: buildTools() });

    await ctx.emit("worker.started", {
      type: "worker.started",
      jobId: cfg.jobId,
      promptLength: cfg.prompt.length,
      model: `${model.publisher}/${model.id}`,
    });

    ctx.log("Agent session created ✓");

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
      const turnsBefore = ctx.currentTurnId;
      await runTurn(ctx, () => ctx.session!.prompt(followUpText), "Auto-continue");
      ctx.log("Auto-continue completed ✓");
      await pushBranchIfChanged(ctx, "auto_continue");

      // If the nudge produced no new turn, the agent is not re-engaging — stop
      // here instead of spinning through the remaining attempts in a tight loop.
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
      await ctx.emit("shim_event", { event: "agent_exit", code: 1, jobId: cfg.jobId });
      await cleanup(ctx, 1);
    }
  }
}
