/**
 * Turn-outcome classification: extracting assistant text and detecting the
 * NEEDS_HUMAN signal (token or pending HITL dialog).
 */

import type { AssistantMessage, TurnOutcome } from "./types.js";

const NEEDS_HUMAN_RE = /\[\[\[ORCHESTRA:NEEDS_HUMAN(?::([^\]]*))?\]\]\]/g;

export function stripNeedsHumanToken(text: string | null | undefined): string {
  if (!text) return text ?? "";
  return String(text).replace(NEEDS_HUMAN_RE, "").trim();
}

export function detectNeedsHuman(text: string | null | undefined): {
  needsHuman: boolean;
  reason: string | null;
} {
  NEEDS_HUMAN_RE.lastIndex = 0;
  const match = NEEDS_HUMAN_RE.exec(text ?? "");
  if (!match) return { needsHuman: false, reason: null };
  return { needsHuman: true, reason: match[1]?.trim() || null };
}

export function extractAssistantText(message: AssistantMessage | undefined | null): string {
  if (!message) return "";
  if (typeof message.content === "string") return message.content;
  return (message.content ?? [])
    .filter((c) => c.type === "text")
    .map((c) => c.text || "")
    .join("");
}

export function lastAssistantFromMessages(messages: AssistantMessage[] | undefined): string {
  if (!Array.isArray(messages)) return "";
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i]?.role === "assistant") {
      return extractAssistantText(messages[i]);
    }
  }
  return "";
}

export function classifyTurnOutcome(params: {
  lastAssistantText: string;
  pendingHitlCount: number;
  agentEndMessages: AssistantMessage[] | undefined;
}): TurnOutcome {
  if (params.pendingHitlCount > 0) {
    return { needsHuman: true, reason: "HITL dialog pending", source: "hitl" };
  }
  const text = params.lastAssistantText || lastAssistantFromMessages(params.agentEndMessages);
  const { needsHuman, reason } = detectNeedsHuman(text);
  if (needsHuman) return { needsHuman: true, reason, source: "token" };
  return { needsHuman: false, reason: null, source: "none" };
}

/** Serialize pi tool stream chunks (avoids "[object Object]" in logs/context). */
export function formatToolChunk(value: unknown): string {
  if (value == null) return "";
  if (typeof value === "string") return value;
  if (typeof value === "object") {
    const v = value as { content?: Array<{ text?: string }> };
    if (Array.isArray(v.content)) {
      return v.content
        .map((c) => c.text ?? (typeof c === "string" ? c : JSON.stringify(c)))
        .join("");
    }
    try {
      return JSON.stringify(value);
    } catch {
      return String(value);
    }
  }
  return String(value);
}
