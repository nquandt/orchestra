/**
 * Azure Service Bus transport: connect (sender + command receiver), job-command
 * dispatch, and resource cleanup. Event emission itself lives on WorkerContext.
 */

import { ServiceBusClient } from "@azure/service-bus";
import type { WorkerContext } from "./context.js";
import { wakeIdleWaiter } from "./hitl.js";
import { addRepoToSession } from "./add-repo.js";
import type { JobCommand } from "./types.js";

/** Connect the sender and subscribe to job-commands (no-op when SB disabled). */
export async function connectServiceBus(ctx: WorkerContext): Promise<void> {
  if (!ctx.cfg.sbEnabled) return;
  ctx.log("Connecting to Service Bus...");
  const WebSocket = (await import("ws")).default;
  ctx.sbClient = new ServiceBusClient(ctx.cfg.sbConn, {
    webSocketOptions: { webSocket: WebSocket as unknown as typeof globalThis.WebSocket },
    retryOptions: { maxRetries: 2, retryDelayInMs: 2000, timeoutInMs: 15000 },
  });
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
