/**
 * Worker adapter: bootstrap + Service Bus + git handoff around @orchestra/harness.
 */

import { AgentHarness, type FollowUpSource } from "@orchestra/harness";
import { existsSync } from "node:fs";
import type { WorkerContext } from "./context.js";
import { redactSecrets } from "./logging.js";
import { connectServiceBus, cleanup } from "./service-bus.js";
import { logContinuationTaskHint } from "./hitl.js";
import {
  buildHandoffObject,
  autoPushIfEnabled,
  postTaskNoteIfNeeded,
  writeHandoffFile,
} from "./git-handoff.js";
import { runPrePushValidation } from "./pipeline-pre-push.js";
import { ValidatingFollowUpSource } from "./validation-retry.js";
import { SbFollowUpSource, SbHarnessSink } from "./harness-adapter.js";
import { RemoteSyncFollowUpSource } from "./remote-sync.js";
import { emitWorkspaceChanges } from "./fs-explorer.js";
import { startTokenRenewal } from "./token-renewal.js";
import { reconcileAgentIdentities } from "./agent-reconcile.js";
import { toHarnessConfig } from "./harness-config.js";

async function gracefulShutdown(ctx: WorkerContext, reason: string, exitCode: number): Promise<void> {
  if (ctx.shuttingDown) return;
  ctx.shuttingDown = true;
  ctx.shutdownReason = reason;
  ctx.shutdownSuccess = reason === "worker exit";
  ctx.log(`Graceful shutdown (${reason})`);
  try {
    await ctx.harness?.abort();
  } catch {}
  try {
    // Reuse the in-session validation result when the repo hasn't changed since
    // (ValidatingFollowUpSource clears it whenever a new turn starts).
    const validation = ctx.lastValidation ?? (await runPrePushValidation(ctx));
    if (validation.blocked) {
      ctx.shutdownSuccess = false;
    } else {
      await autoPushIfEnabled(ctx, reason);
    }
  } catch (e) {
    ctx.logError(`shutdown validation/push failed (${reason})`, e);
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
  ctx.stopTokenRenewal?.();
  await cleanup(ctx, exitCode);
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

  // Keep the job-bound agent token fresh. Renewal re-resolves capabilities server-side, so a
  // capability revoked mid-job takes effect here within one TTL.
  ctx.stopTokenRenewal = startTokenRenewal({
    log: (msg) => ctx.log(msg),
    logError: (msg, err) => ctx.logError(msg, err),
  });

  const sink = new SbHarnessSink(ctx);
  let followUp: FollowUpSource = new ValidatingFollowUpSource(
    new SbFollowUpSource(ctx), ctx, runPrePushValidation);
  if (cfg.remoteSession) followUp = new RemoteSyncFollowUpSource(followUp, ctx);

  ctx.harness = new AgentHarness(toHarnessConfig(cfg), {
    followUp,
    sink,
    callbacks: {
      onLog: (msg) => ctx.log(msg),
      onError: (msg, err) => ctx.logError(msg, err),
      onAgentEnd: async ({ needsHuman, prematureStop }) => {
        ctx.lastNeedsHuman = needsHuman;
        if (needsHuman) logContinuationTaskHint(ctx, null);
        if (prematureStop) {
          ctx.log("Agent stopped after announcing more work with no tool call — premature stop, will auto-continue");
        }
        await autoPushIfEnabled(ctx, "agent_end");
        // After the push attempt, so the summary reflects the turn's final state.
        // Emitted whether or not anything was pushed: with auto-push off the
        // sandbox is the only place these changes exist, which is exactly when a
        // persisted summary is worth having.
        await emitWorkspaceChanges(ctx, "agent_end");
      },
    },
  });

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
      return;
    }

    // Report this repo's declared agent identities now that the checkout is confirmed present.
    // The API decides what is honoured; the worker only reports what the repo says.
    if (process.env.REPO_URL) {
      await reconcileAgentIdentities(
        cfg.repoDir,
        process.env.REPO_URL,
        { log: (msg) => ctx.log(msg), logError: (msg, err) => ctx.logError(msg, err) },
      );
    }

    ctx.log("Running agent harness...");
    await ctx.harness.run();
    await gracefulShutdown(ctx, "worker exit", 0);
  } catch (err) {
    if (ctx.shuttingDown) {
      await cleanup(ctx, 1);
    } else {
      ctx.logError("Worker failed", err);
      await autoPushIfEnabled(ctx, "worker error");
      await ctx.emit("worker.error", {
        type: "worker.error",
        jobId: cfg.jobId,
        error: redactSecrets((err as { message?: string })?.message ?? String(err)),
      });
      await cleanup(ctx, 1);
    }
  }
}
