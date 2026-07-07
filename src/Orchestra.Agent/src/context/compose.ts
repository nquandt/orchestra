import type { Message, ModelInfo, ToolDefinition } from "../types.js";
import type { ComposeOptions, SessionMemory, ComposedContext } from "./types.js";
import { defaultEmptySummary } from "./summarize.js";
import { estimateMessagesTokens, estimateToolsTokens, workRegionTokenBudget } from "./estimate.js";

const DEFAULT_RECENT_TOOL_RESULTS_MAX = 8;

/** Max chars for rolling summary in composed prompts — prevents summary eating the window. */
export const MAX_SUMMARY_CHARS = 4500;

/** Stable header/footer around the rolling summary — only the middle body changes on compress. */
export const SESSION_GOAL_HEADER = "## Session goal";
export const TURN_STEER_HEADER = "## This turn";
export const PROGRESS_SO_FAR_HEADER = "## What happened so far";
export const PROGRESS_CONTINUE_FOOTER =
  "Continue the task above. Re-read the Goal and Current plan sections before acting. If exploration is already done, stop reading and implement with edit/write now — do not start unrelated work.";

export function formatProgressMessage(summary: string): string {
  const body =
    summary.trim().length > CONTEXT.MAX_SUMMARY_CHARS
      ? `${summary.trim().slice(0, CONTEXT.MAX_SUMMARY_CHARS)}\n\n[summary truncated]`
      : summary.trim();
  return `${PROGRESS_SO_FAR_HEADER}\n\n${body}\n\n${PROGRESS_CONTINUE_FOOTER}`;
}

export const CONTEXT = {
  MAX_CONTEXT_RETRIES: 2,
  DEFAULT_RECENT_TOOL_RESULTS_MAX,
  MAX_SUMMARY_CHARS,
};

function roleForMemoryMessage(_systemLike: boolean): "user" {
  return "user";
}

function assistantToolCallCount(msg: Message): number {
  if (msg.role !== "assistant") return 0;
  return msg.content.filter((b) => b.type === "toolCall").length;
}

/** Indices of tool-result batches: consecutive toolResult messages after an assistant tool-call turn. */
function toolResultRoundRanges(messages: Message[]): Array<{ start: number; end: number }> {
  const ranges: Array<{ start: number; end: number }> = [];
  let i = 0;
  while (i < messages.length) {
    if (assistantToolCallCount(messages[i]!) > 0) {
      const start = i + 1;
      let end = start;
      while (end < messages.length && messages[end]!.role === "toolResult") end++;
      if (end > start) ranges.push({ start, end });
      i = end;
      continue;
    }
    i++;
  }
  return ranges;
}

function keepRecentToolResultRounds(messages: Message[], maxRounds: number): Message[] {
  if (maxRounds <= 0) {
    return messages.filter((m) => m.role !== "toolResult" && assistantToolCallCount(m) === 0);
  }

  const ranges = toolResultRoundRanges(messages);
  if (ranges.length <= maxRounds) return messages;

  const keptRanges = ranges.slice(-maxRounds);
  const keptToolIndices = new Set(
    keptRanges.flatMap((r) => Array.from({ length: r.end - r.start }, (_, j) => r.start + j)),
  );
  const keptAssistantIndices = new Set(keptRanges.map((r) => r.start - 1));

  return messages.filter((m, i) => {
    if (m.role === "toolResult") return keptToolIndices.has(i);
    if (assistantToolCallCount(m) > 0) return keptAssistantIndices.has(i);
    return true;
  });
}

function toolCallIds(msg: Message): string[] {
  if (msg.role !== "assistant") return [];
  return msg.content.filter((b) => b.type === "toolCall").map((b) => (b as { id: string }).id);
}

/** Drop orphan tool results and assistant tool-call turns missing any required tool response. */
function sanitizeToolCallSequences(messages: Message[]): Message[] {
  const out: Message[] = [];
  let i = 0;
  while (i < messages.length) {
    const msg = messages[i]!;
    if (msg.role === "toolResult") {
      i++;
      continue;
    }
    if (assistantToolCallCount(msg) > 0) {
      const expected = toolCallIds(msg);
      const results: Array<Extract<Message, { role: "toolResult" }>> = [];
      let j = i + 1;
      while (j < messages.length && messages[j]!.role === "toolResult") {
        results.push(messages[j] as Extract<Message, { role: "toolResult" }>);
        j++;
      }
      const resultById = new Map(results.map((r) => [r.toolCallId, r]));
      const matched = expected.map((id) => resultById.get(id)).filter((r): r is NonNullable<typeof r> => !!r);
      if (matched.length === expected.length) {
        out.push(msg, ...matched);
      }
      i = j;
      continue;
    }
    out.push(msg);
    i++;
  }
  return out;
}

function finalizeComposedMessages(messages: Message[]): Message[] {
  let start = 0;
  while (start < messages.length && messages[start]!.role === "toolResult") start++;
  return sanitizeToolCallSequences(start > 0 ? messages.slice(start) : messages);
}

function hasNonemptySummary(memory: SessionMemory): boolean {
  return (memory.summary ?? "").trim().length > 0;
}

function trimToolOutputs(messages: Message[], recentToolResultsMax: number): Message[] {
  const ranges = toolResultRoundRanges(messages);
  const filtered =
    ranges.length > recentToolResultsMax ? keepRecentToolResultRounds(messages, recentToolResultsMax) : messages;
  return finalizeComposedMessages(filtered);
}

/** Start index for append-only suffix — only current-turn work not yet folded into memory. */
export function suffixStartIndex(memory: SessionMemory): number {
  const anchorIndex = memory.turnAnchorIndex ?? 0;
  return Math.max(anchorIndex + 1, memory.lastFoldedMessageCount ?? anchorIndex + 1);
}

/** Whether to use anchor → memory → continue instead of raw history replay. */
export function usesStructuredLayout(memory: SessionMemory): boolean {
  const anchorIndex = memory.turnAnchorIndex;
  if (anchorIndex === undefined) return hasNonemptySummary(memory);
  const foldedPastAnchor = suffixStartIndex(memory) > anchorIndex + 1;
  return hasNonemptySummary(memory) || foldedPastAnchor;
}

function buildBody(
  messages: Message[],
  model: ModelInfo,
  systemPrompt: string,
  tools: ToolDefinition[],
  recentToolResultsMax: number,
): Message[] {
  const body = finalizeComposedMessages(messages);
  const budget = workRegionTokenBudget(model, systemPrompt, estimateToolsTokens(tools));
  if (estimateMessagesTokens(body) <= budget) return body;
  return trimToolOutputs(body, recentToolResultsMax);
}

function buildSuffix(
  history: Message[],
  memory: SessionMemory,
  model: ModelInfo,
  systemPrompt: string,
  tools: ToolDefinition[],
  recentToolResultsMax: number,
): Message[] {
  return buildBody(history.slice(suffixStartIndex(memory)), model, systemPrompt, tools, recentToolResultsMax);
}

function buildStructuredPrefix(memory: SessionMemory): Message[] {
  const prefix: Message[] = [];
  const session = memory.sessionUserPrompt?.trim();
  const turn = memory.turnUserPrompt?.trim();

  if (session && turn && session !== turn) {
    prefix.push({ role: roleForMemoryMessage(false), content: `${SESSION_GOAL_HEADER}\n${session}` });
    prefix.push({ role: roleForMemoryMessage(false), content: `${TURN_STEER_HEADER}\n${turn}` });
  } else if (session || turn) {
    prefix.push({ role: roleForMemoryMessage(false), content: session ?? turn! });
  }

  const summary = hasNonemptySummary(memory) ? memory.summary : defaultEmptySummary();
  prefix.push({
    role: roleForMemoryMessage(false),
    content: formatProgressMessage(summary),
  });
  return prefix;
}

/** Index to slice history when replaying without structured layout. */
function composeSliceStart(memory: SessionMemory): number {
  const turnAnchor = memory.turnAnchorIndex ?? 0;
  if (turnAnchor === 0) return 0;
  if (hasNonemptySummary(memory)) return turnAnchor;
  return memory.sessionAnchorIndex ?? 0;
}

export function composeContext(input: {
  systemPrompt: string;
  memory: SessionMemory;
  history: Message[];
  model: ModelInfo;
  options?: ComposeOptions;
}): ComposedContext {
  const { memory, history, model, systemPrompt, options } = input;
  const recentToolResultsMax = options?.recentToolResultsMax ?? DEFAULT_RECENT_TOOL_RESULTS_MAX;
  const tools = options?.tools ?? [];

  if (!usesStructuredLayout(memory)) {
    const composedBody = buildBody(
      history.slice(composeSliceStart(memory)),
      model,
      systemPrompt,
      tools,
      recentToolResultsMax,
    );
    return { composedMessages: composedBody, recentIncludedCount: composedBody.length };
  }

  const prefix = buildStructuredPrefix(memory);
  const suffix = buildSuffix(history, memory, model, systemPrompt, tools, recentToolResultsMax);
  const composedBody = [...prefix, ...suffix];
  return {
    composedMessages: composedBody,
    recentIncludedCount: composedBody.length,
  };
}
