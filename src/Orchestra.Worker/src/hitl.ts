/**
 * Human-in-the-loop: the idle follow-up queue used between turns. The agent
 * has no blocking extension-UI concept (that was pi-specific) — pausing for a
 * human is driven entirely by the [[[ORCHESTRA:NEEDS_HUMAN]]] text-token
 * protocol, read out of message_end/agent_end in turn-outcome.ts.
 */

import type { FollowUpMessage } from "@orchestra/harness";
import type { WorkerContext } from "./context.js";

export function wakeIdleWaiter(ctx: WorkerContext): void {
  if (ctx.idleWake) {
    const wake = ctx.idleWake;
    ctx.idleWake = null;
    wake();
  }
}

/** Resolve with the next queued follow-up, or null after `ms` of idle. */
export function waitForFollowUp(ctx: WorkerContext, ms: number): Promise<FollowUpMessage | null> {
  return new Promise((resolve) => {
    if (ctx.followUpQueue.length > 0) {
      resolve(ctx.followUpQueue.shift() ?? null);
      return;
    }
    const timer = setTimeout(() => {
      ctx.idleWake = null;
      resolve(null);
    }, ms);
    ctx.idleWake = () => {
      clearTimeout(timer);
      resolve(ctx.followUpQueue.shift() ?? null);
    };
  });
}

export function logContinuationTaskHint(ctx: WorkerContext, reason: string | null): void {
  if (!process.env.ORCA_API_URL || !process.env.ORCA_TOKEN) return;
  ctx.log(
    `Needs human input${reason ? `: ${reason}` : ""}. Continuation option: orca task create --title "Follow-up" --description "..." --mode wait-for-human`,
  );
}
