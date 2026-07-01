import type { Message, StopReason } from "./types.js";

/**
 * Event field names intentionally mirror the previous pi event shapes closely
 * so a consumer written against pi's PiEvent union (turn_start, message_update,
 * tool_execution_start/update/end, agent_end) only needs a rename-level port,
 * not a rewrite.
 */
export type AgentEvent =
  | { type: "turn_start"; timestamp: number }
  | { type: "turn_end"; timestamp: number }
  | {
      type: "message_update";
      assistantMessageEvent: { type: "text_delta"; delta: string; partial?: { model?: string } };
      message?: { model?: string };
    }
  | { type: "message_end"; message: Message }
  | { type: "tool_execution_start"; toolCallId: string; toolName: string; args: Record<string, unknown> }
  | { type: "tool_execution_update"; toolCallId: string; output: string }
  | { type: "tool_execution_end"; toolCallId: string; toolName: string; result: string; isError: boolean }
  | { type: "agent_end"; messages: Message[]; error?: string; isError: boolean };

export type AgentEventHandler = (event: AgentEvent) => void | Promise<void>;

export function extractAssistantText(message: Message | undefined): string {
  if (!message || message.role !== "assistant") return "";
  return message.content
    .filter((b): b is { type: "text"; text: string } => b.type === "text")
    .map((b) => b.text)
    .join("\n");
}

export type { StopReason };
