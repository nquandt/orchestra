import type { TranscriptMessage, TranscriptState } from "@orchestra/agent-client";

export function latestAssistantText(messages: TranscriptMessage[]): string | null {
  for (let i = messages.length - 1; i >= 0; i--) {
    const msg = messages[i]!;
    if (msg.role === "assistant" && msg.content.trim()) return msg.content;
  }
  return null;
}

/** User + assistant messages only (no tools/system noise). */
export function simplifiedTranscript(state: TranscriptState): string {
  const lines: string[] = [];
  for (const msg of state.messages) {
    if (msg.role === "user") lines.push(`You: ${msg.content}`);
    else if (msg.role === "assistant") lines.push(`Assistant: ${msg.content}`);
  }
  return lines.join("\n\n");
}

/** Full transcript with role labels (includes tools/system). */
export function rawTranscript(state: TranscriptState): string {
  const lines: string[] = [];
  for (const msg of state.messages) {
    const label =
      msg.role === "tool"
        ? `tool:${msg.toolName ?? "unknown"}`
        : msg.role === "log" || msg.role === "system"
          ? msg.role
          : msg.role;
    lines.push(`[${label}]\n${msg.content}`);
  }
  return lines.join("\n\n");
}
