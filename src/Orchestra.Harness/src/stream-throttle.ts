import type { HarnessEvent, HarnessSink } from "./types.js";

const STREAM_FLUSH_MS = 150;

export interface StreamState {
  currentTurnId: number;
  assistantModel: string;
  currentToolCallId: string;
  currentToolName: string;
  pendingTextDelta: string;
  pendingToolOutput: string;
  textFlushTimer: ReturnType<typeof setTimeout> | null;
  toolFlushTimer: ReturnType<typeof setTimeout> | null;
}

export function createStreamState(): StreamState {
  return {
    currentTurnId: 0,
    assistantModel: "",
    currentToolCallId: "",
    currentToolName: "",
    pendingTextDelta: "",
    pendingToolOutput: "",
    textFlushTimer: null,
    toolFlushTimer: null,
  };
}

async function flushTextDelta(sink: HarnessSink, state: StreamState): Promise<void> {
  state.textFlushTimer = null;
  if (!state.pendingTextDelta) return;
  const delta = state.pendingTextDelta;
  state.pendingTextDelta = "";
  await sink.emit({
    type: "message_update",
    turnId: state.currentTurnId,
    assistantMessageEvent: { type: "text_delta", delta },
    message: { role: "assistant", model: state.assistantModel },
  });
}

export function scheduleTextFlush(sink: HarnessSink, state: StreamState): void {
  if (state.textFlushTimer) return;
  state.textFlushTimer = setTimeout(() => {
    void flushTextDelta(sink, state);
  }, STREAM_FLUSH_MS);
}

async function flushToolOutput(sink: HarnessSink, state: StreamState): Promise<void> {
  state.toolFlushTimer = null;
  if (!state.pendingToolOutput || !state.currentToolCallId) return;
  const chunk = state.pendingToolOutput;
  state.pendingToolOutput = "";
  await sink.emit({
    type: "tool_execution_update",
    toolCallId: state.currentToolCallId,
    toolName: state.currentToolName,
    partialResult: chunk,
  });
}

export function scheduleToolFlush(sink: HarnessSink, state: StreamState): void {
  if (state.toolFlushTimer) return;
  state.toolFlushTimer = setTimeout(() => {
    void flushToolOutput(sink, state);
  }, STREAM_FLUSH_MS);
}

export async function flushAllStreams(sink: HarnessSink, state: StreamState): Promise<void> {
  if (state.textFlushTimer) {
    clearTimeout(state.textFlushTimer);
    state.textFlushTimer = null;
  }
  if (state.toolFlushTimer) {
    clearTimeout(state.toolFlushTimer);
    state.toolFlushTimer = null;
  }
  await flushTextDelta(sink, state);
  await flushToolOutput(sink, state);
}
