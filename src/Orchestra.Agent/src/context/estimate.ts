import type { Message, ModelInfo, ToolDefinition } from "../types.js";

/** Cheap token estimator — spec v1 uses chars/4 until provider usage headers exist. */
export const CHARS_PER_TOKEN = 4;

export const COMPOSE_HEADROOM_TOKENS = 2048;
/** Compress when estimated composed input reaches this fraction of available context. */
export const COMPOSE_FILL_RATIO = 0.72;

export function estimateTextTokens(text: string): number {
  if (!text) return 0;
  return Math.ceil(text.length / CHARS_PER_TOKEN);
}

export function estimateMessageTokens(message: Message): number {
  if (message.role === "user") return estimateTextTokens(message.content);
  if (message.role === "toolResult") return estimateTextTokens(message.content) + 8;
  let tokens = 0;
  for (const block of message.content) {
    if (block.type === "text") tokens += estimateTextTokens(block.text);
    if (block.type === "toolCall") {
      tokens += estimateTextTokens(block.name) + estimateTextTokens(JSON.stringify(block.arguments)) + 12;
    }
  }
  return tokens + 8;
}

export function estimateMessagesTokens(messages: Message[]): number {
  return messages.reduce((sum, m) => sum + estimateMessageTokens(m), 0);
}

export function estimateToolsTokens(tools: ToolDefinition[]): number {
  if (tools.length === 0) return 0;
  const schema = tools.map((t) => ({
    name: t.name,
    description: t.description,
    parameters: t.parameters,
  }));
  return estimateTextTokens(JSON.stringify(schema));
}

export function availableContextTokens(
  model: ModelInfo,
  systemPrompt: string,
  toolsTokenEstimate: number,
): number {
  return Math.max(
    0,
    model.contextWindow -
      estimateTextTokens(systemPrompt) -
      toolsTokenEstimate -
      model.maxTokens -
      COMPOSE_HEADROOM_TOKENS,
  );
}

export function workRegionTokenBudget(
  model: ModelInfo,
  systemPrompt: string,
  toolsTokenEstimate: number,
): number {
  return Math.floor(availableContextTokens(model, systemPrompt, toolsTokenEstimate) * COMPOSE_FILL_RATIO);
}

/** First index in `messages` where the suffix fits the token budget. */
export function suffixStartForTokenBudget(messages: Message[], maxTokens: number): number {
  if (maxTokens <= 0) return messages.length;
  let start = 0;
  while (start < messages.length && estimateMessagesTokens(messages.slice(start)) > maxTokens) {
    start++;
  }
  return start;
}

export function estimatePromptInputTokens(
  composedMessages: Message[],
  systemPrompt: string,
  tools: ToolDefinition[],
): number {
  return estimateMessagesTokens(composedMessages) + estimateTextTokens(systemPrompt) + estimateToolsTokens(tools);
}

export function composeFillRatio(
  composedMessages: Message[],
  model: ModelInfo,
  systemPrompt: string,
  tools: ToolDefinition[],
): number {
  const available = availableContextTokens(model, systemPrompt, estimateToolsTokens(tools));
  if (available <= 0) return 1;
  return estimatePromptInputTokens(composedMessages, systemPrompt, tools) / available;
}
