import type { ModelProvider } from "../provider/model-provider.js";
import type { Message, ModelInfo, ToolDefinition } from "../types.js";
import type { AgentEvent } from "../events.js";
import { composeContext } from "./compose.js";
import { COMPOSE_FILL_RATIO, composeFillRatio } from "./estimate.js";
import { defaultEmptySummary, updateMemory } from "./summarize.js";
import type { SessionMemory } from "./types.js";

export interface CompressState {
  history: Message[];
  memory: SessionMemory;
  client: ModelProvider;
  model: ModelInfo;
  systemPrompt: string;
  tools: ToolDefinition[];
  abortSignal?: AbortSignal;
}

const MIN_MESSAGES_PER_COMPRESS = 8;
const MIN_NEW_MESSAGES_SINCE_COMPRESS = 6;

function workRegionStart(memory: SessionMemory): number {
  const anchorIndex = memory.turnAnchorIndex ?? -1;
  return Math.max(anchorIndex + 1, memory.lastFoldedMessageCount ?? anchorIndex + 1);
}

function messagesSinceLastCompress(history: Message[], memory: SessionMemory): number {
  if (memory.historyLengthAtLastCompress === undefined) return history.length;
  return history.length - memory.historyLengthAtLastCompress;
}

function currentFillRatio(state: CompressState): number {
  const composed = composeContext({
    systemPrompt: state.systemPrompt,
    memory: state.memory,
    history: state.history,
    model: state.model,
    options: { tools: state.tools },
  });
  return composeFillRatio(composed.composedMessages, state.model, state.systemPrompt, state.tools);
}

/** Pi-like: compress only when the composed prompt is actually nearing the context window. */
export function needsCompression(state: CompressState): boolean {
  if (currentFillRatio(state) < COMPOSE_FILL_RATIO) return false;
  if (
    state.memory.historyLengthAtLastCompress !== undefined &&
    messagesSinceLastCompress(state.history, state.memory) < MIN_NEW_MESSAGES_SINCE_COMPRESS
  ) {
    return false;
  }
  return true;
}

function computeDroppableEnd(state: CompressState): number | null {
  const workStart = workRegionStart(state.memory);
  const lastFolded = state.memory.lastFoldedMessageCount ?? workStart;
  if (lastFolded >= state.history.length) return null;

  let end = Math.min(lastFolded + MIN_MESSAGES_PER_COMPRESS, state.history.length);
  while (end <= state.history.length) {
    const trialMemory: SessionMemory = { ...state.memory, lastFoldedMessageCount: end };
    const fill = composeFillRatio(
      composeContext({
        systemPrompt: state.systemPrompt,
        memory: trialMemory,
        history: state.history,
        model: state.model,
        options: { tools: state.tools },
      }).composedMessages,
      state.model,
      state.systemPrompt,
      state.tools,
    );
    if (fill < COMPOSE_FILL_RATIO) {
      return end > lastFolded ? end : null;
    }
    if (end === state.history.length) break;
    end = Math.min(end + MIN_MESSAGES_PER_COMPRESS, state.history.length);
  }
  return state.history.length > lastFolded ? state.history.length : null;
}

/** Fold newly droppable history into rolling memory (incremental — never re-summarize the same prefix). */
export async function maybeCompressHistory(
  state: CompressState,
  emit: (event: AgentEvent) => Promise<void>,
): Promise<SessionMemory | null> {
  if (!needsCompression(state)) return null;

  const droppableEnd = computeDroppableEnd(state);
  if (droppableEnd === null) return null;

  const lastFolded = state.memory.lastFoldedMessageCount ?? workRegionStart(state.memory);
  const messagesToSummarize = state.history.slice(lastFolded, droppableEnd);
  if (messagesToSummarize.length === 0) return null;

  await emit({ type: "context_compress_start", timestamp: Date.now() });
  const updated = await updateMemory({
    client: state.client,
    model: state.model,
    systemPrompt: state.systemPrompt,
    memory: { ...state.memory, summary: state.memory.summary || defaultEmptySummary() },
    messagesToSummarize,
    signal: state.abortSignal,
  });
  const memory: SessionMemory = {
    ...updated,
    sessionUserPrompt: state.memory.sessionUserPrompt,
    sessionAnchorIndex: state.memory.sessionAnchorIndex,
    turnUserPrompt: state.memory.turnUserPrompt,
    turnAnchorIndex: state.memory.turnAnchorIndex,
    lastFoldedMessageCount: droppableEnd,
    historyLengthAtLastCompress: state.history.length,
  };
  await emit({
    type: "context_compress_end",
    timestamp: Date.now(),
    newSummaryLength: memory.summary.length,
    messagesFolded: messagesToSummarize.length,
  });
  return memory;
}
