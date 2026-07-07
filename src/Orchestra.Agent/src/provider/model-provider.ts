import type { Message, ModelInfo, ToolDefinition } from "../types.js";

/** Streaming deltas emitted while a turn is in progress. */
export type StreamTurnEvent =
  | { type: "text_delta"; delta: string }
  | { type: "toolcall_delta"; toolCallId: string; delta: string };

export type StreamTurnCallback = (event: StreamTurnEvent) => void;

/**
 * Abstraction over Azure Foundry (and test doubles). The agent loop, compression,
 * and summarization depend on this interface — not on live HTTP.
 */
export interface ModelProvider {
  listModels(): Promise<ModelInfo[]>;
  streamTurn(
    model: ModelInfo,
    systemPrompt: string,
    messages: Message[],
    tools: ToolDefinition[],
    onEvent: StreamTurnCallback,
    signal?: AbortSignal,
  ): Promise<Message & { role: "assistant" }>;
}
