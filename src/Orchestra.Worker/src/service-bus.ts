/**
 * Azure Service Bus transport: connect (sender + command receiver), job-command
 * dispatch, and resource cleanup. Event emission itself lives on WorkerContext.
 */

import { createServiceBusClient } from "./sb-transport.js";
import type { WorkerContext } from "./context.js";
import { wakeIdleWaiter } from "./hitl.js";
import { addRepoToSession } from "./add-repo.js";
import { pushBranchIfChanged } from "./git-handoff.js";
import { handleFsCommand, isFsCommand } from "./fs-explorer.js";
import { isAgentMode, formatPlanAsInstruction, normalizePlanEntries } from "@orchestra/agent";
import type { JobCommand } from "./types.js";

/** Connect the sender and subscribe to job-commands (no-op when SB disabled). */
export async function connectServiceBus(ctx: WorkerContext): Promise<void> {
  if (!ctx.cfg.sbEnabled) return;
  ctx.log("Connecting to Service Bus...");
  const { client, auth } = await createServiceBusClient(ctx.cfg.sbConn);
  ctx.log(`Service Bus auth: ${auth}`);
  ctx.sbClient = client;
  ctx.sender = ctx.sbClient.createSender("job-events");
  await ctx.sender.createMessageBatch();
  ctx.log("Service Bus connected ✓");
  await ctx.flushPendingLogs();
  await ctx.emitEntrypointLogs();

  try {
    ctx.receiver = ctx.sbClient.createReceiver("job-commands");
    ctx.receiver.subscribe(
      {
        processMessage: async (msg) => {
          if ((msg.applicationProperties ?? {})["jobId"] !== ctx.cfg.jobId) {
            await ctx.receiver!.abandonMessage(msg);
            return;
          }
          const cmd = (typeof msg.body === "string" ? JSON.parse(msg.body) : msg.body) as JobCommand;
          ctx.log(`← Command: ${cmd.type}`);
          await handleJobCommand(ctx, cmd);
          await ctx.receiver!.completeMessage(msg);
        },
        processError: async (args) => ctx.logError("cmd error", args.error),
      },
      { autoCompleteMessages: false },
    );
    ctx.log("Command listener ready ✓");
  } catch (err) {
    ctx.logError("job-commands subscription failed (non-fatal)", err);
  }
}

export async function handleJobCommand(ctx: WorkerContext, cmd: JobCommand): Promise<void> {
  // "steer" (mid-turn interruption) isn't supported by the agent's synchronous
  // turn loop — queue it as a follow-up instead, same as "follow_up".
  if ((cmd.type === "steer" || cmd.type === "follow_up") && cmd.text) {
    ctx.followUpQueue.push({ text: cmd.text, origin: cmd.origin });
    wakeIdleWaiter(ctx);
  } else if (
    cmd.type === "hitl_response" ||
    cmd.type === "extension_ui_response" ||
    cmd.type === "confirm_response" ||
    cmd.type === "input_response"
  ) {
    // No-op: HITL is now the NEEDS_HUMAN text-token + follow-up protocol, not
    // a blocking extension-UI request — nothing to respond to on this path.
    ctx.log(`Ignoring legacy HITL command: ${cmd.type}`);
  } else if (cmd.type === "add_repo") {
    // Mid-session repo add (Phase W5): clone now; the directive queued on the
    // context is prepended to the agent's next follow-up. No wake — adding a
    // repo shouldn't force a turn (an empty wake would end the session).
    await addRepoToSession(ctx, cmd as { name?: string; url?: string; branch?: string; description?: string });
  } else if (cmd.type === "push_branch") {
    // Explicit user request, so it bypasses the auto-push setting entirely — that setting governs
    // whether a session pushes *on its own*, not whether the user may ask for one.
    ctx.log("← Command: push_branch — pushing work branch on request");
    await pushBranchIfChanged(ctx, "user requested push");
  } else if (isFsCommand(cmd.type)) {
    // Read-only workspace projection for the web file explorer. Deliberately not
    // gated on the agent being idle: browsing is an observer action and must not
    // wait on, or perturb, the turn in flight.
    await handleFsCommand(ctx, cmd as { type: string; requestId?: string; path?: string; depth?: number });
  } else if (cmd.type === "set_mode") {
    // Mid-session mode switch. Deliberately not a wake: switching what the agent is
    // allowed to do should not force a turn, and the new tool set takes effect from the
    // next step anyway because loop.ts re-reads state.tools every step. History is kept —
    // reading a plan and then switching to agent to execute it is the whole point.
    const mode = (cmd as { mode?: string }).mode;
    if (isAgentMode(mode)) {
      ctx.log(`← Command: set_mode — switching to ${mode} mode`);
      await ctx.harness?.setMode(mode);
    } else {
      ctx.logError(`set_mode ignored: "${mode}" is not a known agent mode`);
    }
  } else if (cmd.type === "build_from_plan") {
    // "Build": act on a published plan without a new session — switch to agent mode,
    // then queue the plan as the next follow-up. One atomic command rather than
    // `set_mode` + `follow_up` fired separately from the client: that would leave a
    // window where the mode switch lands but the follow-up call fails, silently
    // stranding the session in agent mode having never been told the plan.
    const entries = normalizePlanEntries(cmd.entries);
    if (entries.length === 0) {
      ctx.logError("build_from_plan ignored: entries were empty or invalid");
    } else {
      const fresh = Boolean(cmd.fresh);
      ctx.log(`← Command: build_from_plan — ${entries.length} step(s), fresh=${fresh}`);
      await ctx.harness?.setMode("agent");
      ctx.followUpQueue.push({
        text: formatPlanAsInstruction(entries),
        origin: cmd.origin,
        resetContextBefore: fresh,
      });
      wakeIdleWaiter(ctx);
    }
  } else if (cmd.type === "cancel") {
    await ctx.harness?.abort();
  }
}

/** Close Service Bus resources and exit the process. */
export async function cleanup(ctx: WorkerContext, exitCode: number): Promise<never> {
  ctx.log(`Cleaning up (exit=${exitCode})...`);
  try {
    if (ctx.receiver) await ctx.receiver.close();
  } catch {}
  try {
    if (ctx.sender) await ctx.sender.close();
  } catch {}
  try {
    if (ctx.sbClient) await ctx.sbClient.close();
  } catch {}
  ctx.log(`Done. Runtime: ${((Date.now() - ctx.startTime) / 1000).toFixed(1)}s`);
  process.exit(exitCode);
}
