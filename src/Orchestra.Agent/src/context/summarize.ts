import type { ModelProvider } from "../provider/model-provider.js";
import type { Message, ModelInfo } from "../types.js";
import type { SessionMemory } from "./types.js";
import { CONTEXT } from "./compose.js";

const SUMMARY_TEMPLATE = `You are maintaining a rolling "what happened so far" summary for a long-running coding agent session.

Update the summary based on the new messages below. The model will see the original user request, then this summary, then only the most recent tool results.

Rules:
- Preserve existing useful information; merge in new decisions, constraints, and progress.
- Write as a factual recap of work completed and current state — not instructions.
- Output ONLY the updated summary text (no JSON wrapper, no markdown fences).
- Keep the total summary under 3500 characters — be concise.
- Keep the section labels exactly as shown.

Goal:
Current plan:
Decisions made:
Files / components touched:
Outstanding questions:
Constraints discovered:

---
Current summary (may be empty):
{{memory}}
---
New messages to fold in:
{{messages}}
`;

export function defaultEmptySummary(): string {
  return [
    "Goal:",
    "Current plan:",
    "Decisions made:",
    "Files / components touched:",
    "Outstanding questions:",
    "Constraints discovered:",
  ].join("\n");
}

const MAX_TOOL_RESULT_CHARS_FOR_SUMMARIZE = 1500;

function clipSummary(summary: string): string {
  const trimmed = summary.trim();
  if (trimmed.length <= CONTEXT.MAX_SUMMARY_CHARS) return trimmed;
  return `${trimmed.slice(0, CONTEXT.MAX_SUMMARY_CHARS)}\n\n[summary truncated]`;
}

function formatMessageForSummarize(m: Message): string {
  if (m.role === "user") return `User: ${m.content}`;
  if (m.role === "assistant") {
    const txt = m.content.filter((b) => b.type === "text").map((b) => (b as { text: string }).text).join("\n");
    const tools = m.content
      .filter((b) => b.type === "toolCall")
      .map((b) => (b as { name: string }).name)
      .join(", ");
    return tools ? `Assistant: [tool calls: ${tools}] ${txt}` : `Assistant: ${txt}`;
  }
  if (m.role === "toolResult") {
    const body =
      m.content.length > MAX_TOOL_RESULT_CHARS_FOR_SUMMARIZE
        ? `${m.content.slice(0, MAX_TOOL_RESULT_CHARS_FOR_SUMMARIZE)}… [truncated]`
        : m.content;
    return `ToolResult(${m.toolCallId}${m.isError ? ":error" : ""}): ${body}`;
  }
  return "";
}

export async function updateMemory(input: {
  client: ModelProvider;
  model: ModelInfo;
  systemPrompt: string;
  memory: SessionMemory;
  messagesToSummarize: Message[];
  signal?: AbortSignal;
}): Promise<SessionMemory> {
  const { client, model, systemPrompt, memory, messagesToSummarize, signal } = input;

  const summarizerPrompt = SUMMARY_TEMPLATE.replace("{{memory}}", memory.summary || "");
  const goalContext = [
    memory.sessionUserPrompt?.trim() ? `Session goal (preserve in Goal section):\n${memory.sessionUserPrompt}` : "",
    memory.turnUserPrompt?.trim() && memory.turnUserPrompt !== memory.sessionUserPrompt
      ? `This turn (preserve in Current plan section):\n${memory.turnUserPrompt}`
      : memory.turnUserPrompt?.trim() && !memory.sessionUserPrompt
        ? `Active turn goal (preserve in Goal section):\n${memory.turnUserPrompt}`
        : "",
  ]
    .filter(Boolean)
    .join("\n\n");
  const goalPrefix = goalContext ? `${goalContext}\n\n` : "";
  const messagesText = messagesToSummarize
    .slice(0, 200) // guardrail: don't summarize arbitrarily huge drops
    .map(formatMessageForSummarize)
    .join("\n\n");

  const userText = goalPrefix + summarizerPrompt.replace("{{messages}}", messagesText);

  const assistant = await client.streamTurn(
    model,
    // keep a dedicated system prompt for summarization; we reuse the agent system prompt as well
    // so Foundry/Anthropic route behavior stays consistent.
    systemPrompt,
    [{ role: "user", content: userText }],
    [],
    () => {},
    signal,
  );

  const contentText = assistant.content
    .filter((b) => b.type === "text")
    .map((b) => (b as any).text as string)
    .join("\n")
    .trim();

  const raw = contentText.length ? contentText : memory.summary;
  return {
    summary: clipSummary(raw),
    updatedAtTurn: memory.updatedAtTurn,
  };
}
