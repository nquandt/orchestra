/**
 * Human-in-the-loop: the follow-up queue (used while the worker is idle between
 * turns), HITL response routing, and blocking extension-UI request handling.
 */

import type { WorkerContext } from "./context.js";
import type { HitlPayload, PiEvent } from "./types.js";

const BLOCKING_UI = new Set(["confirm", "select", "input", "editor"]);

export function wakeIdleWaiter(ctx: WorkerContext): void {
  if (ctx.idleWake) {
    const wake = ctx.idleWake;
    ctx.idleWake = null;
    wake();
  }
}

/** Resolve with the next queued follow-up, or null after `ms` of idle. */
export function waitForFollowUp(ctx: WorkerContext, ms: number): Promise<string | null> {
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

export async function respondToHitl(ctx: WorkerContext, payload: HitlPayload): Promise<void> {
  const raw = payload;
  const id = raw.id || raw.requestId || [...ctx.pendingHitl.keys()].at(-1);
  if (!id) {
    ctx.logError("HITL response with no pending request id");
    return;
  }

  const response: Record<string, unknown> = { type: "extension_ui_response", id };
  if (raw.cancelled) response.cancelled = true;
  else if (raw.confirmed !== undefined) response.confirmed = raw.confirmed;
  else if (raw.value !== undefined) response.value = raw.value;
  else if (raw.type === "confirm_response") response.confirmed = raw.confirmed;
  else if (raw.type === "input_response") response.value = raw.value;

  ctx.pendingHitl.delete(id);
  ctx.log(`HITL response for ${id}`);

  const session = ctx.session;
  let delivered = false;
  if (typeof session?.respondExtensionUi === "function") {
    await session.respondExtensionUi(response);
    delivered = true;
  } else if (session?.extensionUi && typeof session.extensionUi.respond === "function") {
    await session.extensionUi.respond(response);
    delivered = true;
  } else if (typeof session?.send === "function") {
    await session.send(response);
    delivered = true;
  }

  if (!delivered) {
    const fallback =
      response.value ??
      (response.confirmed === true ? "Yes" : response.confirmed === false ? "No" : "");
    if (fallback) {
      ctx.log("HITL SDK API unavailable — queuing follow-up fallback");
      ctx.followUpQueue.push(String(fallback));
      wakeIdleWaiter(ctx);
    } else {
      ctx.logError("HITL SDK API unavailable and no fallback value");
    }
  }

  ctx.agentEnded = false;
  ctx.lastTurnNeedsHuman = true;
  await ctx.emit("worker.hitl_respond", {
    type: "worker.hitl_respond",
    jobId: ctx.cfg.jobId,
    requestId: id,
  });
}

export async function handleExtensionUiRequest(ctx: WorkerContext, event: PiEvent): Promise<void> {
  const method = event.method || event.request?.type;
  // On extension_ui events the SDK puts a plain string in `message`, unlike the
  // AssistantMessage shape used by chat events — read it loosely.
  const message = (event.message as unknown as string | undefined) ?? event.request?.message;
  const req = {
    type: "extension_ui_request",
    id: event.id,
    method,
    message,
    title: event.title ?? event.request?.title,
    options: event.options,
    request: {
      type: method,
      id: event.id,
      message,
      title: event.title ?? event.request?.title,
      options: event.options,
    },
  };
  if (method && BLOCKING_UI.has(method)) {
    ctx.pendingHitl.set(event.id as string, req);
    ctx.lastTurnNeedsHuman = true;
  }
  await ctx.emit("extension_ui_request", req);
}

export function logContinuationTaskHint(ctx: WorkerContext, reason: string | null): void {
  if (!process.env.ORCA_API_URL || !process.env.ORCA_TOKEN) return;
  ctx.log(
    `Needs human input${reason ? `: ${reason}` : ""}. Continuation option: orca task create --title "Follow-up" --description "..." --mode wait-for-human`,
  );
}
