/**
 * Throttled streaming of assistant text deltas and tool output. Deltas are
 * buffered and flushed on a fixed interval (ctx.streamFlushMs) to avoid
 * flooding the event feed with tiny messages.
 */

import type { WorkerContext } from "./context.js";

export async function flushTextDelta(ctx: WorkerContext): Promise<void> {
  ctx.textFlushTimer = null;
  if (!ctx.pendingTextDelta) return;
  const delta = ctx.pendingTextDelta;
  ctx.pendingTextDelta = "";
  await ctx.emit("message_update", {
    type: "message_update",
    turnId: ctx.currentTurnId,
    assistantMessageEvent: { type: "text_delta", delta },
    message: { role: "assistant", model: ctx.assistantModel },
  });
}

export function scheduleTextFlush(ctx: WorkerContext): void {
  if (ctx.textFlushTimer) return;
  ctx.textFlushTimer = setTimeout(() => {
    void flushTextDelta(ctx);
  }, ctx.streamFlushMs);
}

export async function flushToolOutput(ctx: WorkerContext): Promise<void> {
  ctx.toolFlushTimer = null;
  if (!ctx.pendingToolOutput || !ctx.currentToolCallId) return;
  const chunk = ctx.pendingToolOutput;
  ctx.pendingToolOutput = "";
  await ctx.emit("tool_execution_update", {
    type: "tool_execution_update",
    toolCallId: ctx.currentToolCallId,
    toolName: ctx.currentToolName,
    partialResult: chunk,
  });
}

export function scheduleToolFlush(ctx: WorkerContext): void {
  if (ctx.toolFlushTimer) return;
  ctx.toolFlushTimer = setTimeout(() => {
    void flushToolOutput(ctx);
  }, ctx.streamFlushMs);
}

export async function flushAllStreams(ctx: WorkerContext): Promise<void> {
  if (ctx.textFlushTimer) {
    clearTimeout(ctx.textFlushTimer);
    ctx.textFlushTimer = null;
  }
  if (ctx.toolFlushTimer) {
    clearTimeout(ctx.toolFlushTimer);
    ctx.toolFlushTimer = null;
  }
  await flushTextDelta(ctx);
  await flushToolOutput(ctx);
}
