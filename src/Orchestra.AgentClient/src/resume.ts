import type { Message } from "@orchestra/agent";
import type { HarnessEvent } from "@orchestra/harness";

/** Rebuild agent loop history from persisted harness events. */
export function rehydrateHistoryFromEvents(events: HarnessEvent[]): Message[] {
  const history: Message[] = [];
  for (const event of events) {
    if (event.type === "user.message") {
      history.push({ role: "user", content: event.content });
      continue;
    }
    if (event.type === "message_end" && event.message) {
      history.push(event.message);
      continue;
    }
    if (event.type === "tool_execution_end") {
      history.push({
        role: "toolResult",
        toolCallId: event.toolCallId,
        content: event.result,
        isError: event.isError,
      });
    }
  }
  return history;
}
