// Runtime imports come from the dependency-free turn-outcome subpath so browser
// bundles (Orchestra.Web) never pull the full harness (agent SDK, Node APIs).
import { stripNeedsHumanToken, extractAssistantText } from "@orchestra/harness/turn-outcome";
import type { HarnessEvent } from "@orchestra/harness";
import { formatCompactionMessage } from "./context-format.js";
import type { HarnessStatus, TranscriptMessage, TranscriptState } from "./transcript-types.js";

export function createEmptyTranscript(): TranscriptState {
  return { messages: [], status: "idle", currentTurnId: 0 };
}

export function reduceHarnessEvent(state: TranscriptState, event: HarnessEvent): TranscriptState {
  const next: TranscriptState = {
    ...state,
    messages: [...state.messages],
  };
  let msgId = next.messages.length;
  const push = (msg: Omit<TranscriptMessage, "id">): void => {
    next.messages.push({ ...msg, id: `msg-${msgId++}` });
  };

  let assistantBuf = "";
  let assistantId: string | null = null;
  let assistantModel = "";
  const toolsByCallId = new Map<string, string>();

  const flushAssistant = (streaming = false) => {
    if (!assistantBuf && !assistantId) return;
    if (assistantId) {
      const existing = next.messages.find((m) => m.id === assistantId);
      if (existing) {
        existing.content = stripNeedsHumanToken(assistantBuf);
        existing.model = assistantModel;
        existing.isStreaming = streaming;
      }
    } else if (assistantBuf) {
      assistantId = `msg-${msgId++}`;
      next.messages.push({
        id: assistantId,
        role: "assistant",
        content: stripNeedsHumanToken(assistantBuf),
        model: assistantModel,
        timestamp: Date.now(),
        isStreaming: streaming,
      });
    }
    if (!streaming) {
      assistantBuf = "";
      assistantModel = "";
      assistantId = null;
    }
  };

  // Rebuild from scratch for incremental single-event reduce
  const lastAssistant = [...next.messages].reverse().find((m) => m.role === "assistant" && m.isStreaming);
  if (lastAssistant) {
    assistantId = lastAssistant.id;
    assistantBuf = lastAssistant.content;
    assistantModel = lastAssistant.model ?? "";
  }

  // The same rebuild, for tool calls. Without it `toolsByCallId` is always empty
  // when `tool_execution_update`/`_end` arrive — this function reduces one event
  // per call, so the map that `tool_execution_start` populated belongs to a call
  // that has already returned. The result was that every tool call produced two
  // rows: the `start` message with arguments and no result, then a second one
  // from `end` with the result and no arguments. Visible in the portal and the
  // TUI alike, for as long as both have existed.
  for (const m of next.messages) {
    if (m.role === "tool" && m.toolCallId) toolsByCallId.set(m.toolCallId, m.id);
  }

  switch (event.type) {
    case "harness.started":
      next.status = "idle";
      next.model = event.model;
      push({ role: "log", content: `Session started · model ${event.model}`, timestamp: event.timestamp });
      break;

    case "harness.resumed":
      next.model = event.model;
      push({
        role: "log",
        content: `Session resumed · model ${event.model} · ${event.restoredMessages} messages restored`,
        timestamp: event.timestamp,
      });
      break;

    case "harness.model_changed":
      next.model = event.model;
      push({ role: "system", content: `Model switched to ${event.model}`, timestamp: event.timestamp });
      break;

    case "harness.mode_changed":
      // A one-line transcript marker, deliberately: the mode is a property of the
      // session, not a message, so the panel is where it is *displayed*. What belongs in
      // the transcript is the fact that it changed and when — otherwise the tools the
      // agent had at any point in a scrollback are unknowable.
      push({
        role: "system",
        content: `Mode switched to ${event.mode}`,
        timestamp: event.timestamp,
      });
      break;

    case "harness.context_reset":
      // "Build" (fresh context): everything before this point is still in the
      // transcript above, just no longer sent to the model going forward.
      push({
        role: "system",
        content: "Continuing from the plan — earlier context no longer sent to the model",
        timestamp: event.timestamp,
      });
      break;

    // harness.plan is deliberately NOT reduced into the transcript. It is
    // replace-on-update panel state, not append-only message state: reducing it would
    // append one message per revision and leave the reader scrolling to find the current
    // plan. `useSessionPlan` consumes it from the raw event stream instead — the same
    // push-not-poll split `fs_changes` already uses.

    case "harness.stopped":
      next.status = "stopped";
      push({
        role: "log",
        content: `Session ${event.success ? "completed" : "stopped"} (${event.reason})`,
        timestamp: event.timestamp,
      });
      break;

    case "harness.error":
      next.status = "error";
      push({ role: "log", content: `Error: ${event.error}`, timestamp: event.timestamp, logLevel: "error" });
      break;

    case "harness.auto_continue":
      push({
        role: "system",
        content: `↻ Auto-continue ${event.attempt} (${event.reason})`,
        timestamp: event.timestamp,
      });
      break;

    case "harness.rate_limited":
      push({
        role: "log",
        content: `Rate limited — waiting ${Math.round(event.delayMs / 1000)}s (retry ${event.attempt})`,
        timestamp: event.timestamp,
      });
      break;

    case "user.message":
      flushAssistant(false);
      push({ role: "user", content: event.content, origin: event.origin, timestamp: event.timestamp });
      break;

    case "turn_start":
      flushAssistant(false);
      next.currentTurnId = event.turnId;
      next.status = "running";
      push({
        role: "system",
        content: `▶ Turn ${event.turnId} started`,
        timestamp: event.timestamp,
      });
      break;

    case "turn_end":
      flushAssistant(false);
      push({
        role: "system",
        content: `■ Turn ${event.turnId} completed`,
        timestamp: event.timestamp,
      });
      break;

    case "message_update": {
      const delta = event.assistantMessageEvent?.delta ?? "";
      if (delta) {
        assistantBuf += delta;
        if (event.message?.model) assistantModel = event.message.model;
        flushAssistant(true);
      }
      break;
    }

    case "message_end":
      if (event.message?.role === "assistant") {
        // The final message is authoritative — streamed deltas may be partial
        // (throttled batches, or SB reordering dropping chunks on remote sessions).
        const text = extractAssistantText(event.message);
        if (text) assistantBuf = text;
        if (event.message.model) assistantModel = event.message.model;
      }
      flushAssistant(false);
      break;

    case "tool_execution_start": {
      flushAssistant(false);
      const id = `msg-${msgId++}`;
      toolsByCallId.set(event.toolCallId, id);
      next.messages.push({
        id,
        role: "tool",
        content: "",
        toolName: event.toolName,
        toolCallId: event.toolCallId,
        toolArgs: JSON.stringify(event.args).slice(0, 500),
        timestamp: event.timestamp,
        isStreaming: true,
      });
      break;
    }

    case "tool_execution_update": {
      const toolId = toolsByCallId.get(event.toolCallId);
      const tool = toolId ? next.messages.find((m) => m.id === toolId) : undefined;
      if (tool) tool.content += event.partialResult;
      break;
    }

    case "tool_execution_end": {
      let toolId = toolsByCallId.get(event.toolCallId);
      if (!toolId) {
        toolId = `msg-${msgId++}`;
        next.messages.push({
          id: toolId,
          role: "tool",
          content: event.result.slice(0, 4000),
          toolName: event.toolName,
          toolCallId: event.toolCallId,
          timestamp: event.timestamp,
          isError: event.isError,
          isStreaming: false,
        });
      } else {
        const tool = next.messages.find((m) => m.id === toolId);
        if (tool) {
          tool.content = event.result.slice(0, 4000);
          tool.isStreaming = false;
          tool.isError = event.isError;
        }
      }
      break;
    }

    case "agent_end":
      flushAssistant(false);
      next.status = event.needsHuman ? "needs_human" : "idle";
      if (event.hasError) {
        push({
          role: "log",
          content: `Agent error: ${event.error ?? "unknown"}`,
          timestamp: Date.now(),
          logLevel: "error",
        });
      }
      break;

    case "context_compose":
      next.contextUsage = {
        estimatedTokens: event.estimatedInputTokens,
        contextWindow: event.contextWindow,
        recentIncludedCount: event.recentIncludedCount,
      };
      break;

    case "context_compress_start":
      push({
        role: "log",
        content: "⊙ Compacting context…",
        timestamp: event.timestamp,
      });
      break;

    case "context_compress_end":
      push({
        role: "log",
        content: formatCompactionMessage(event.messagesFolded, event.newSummaryLength),
        timestamp: event.timestamp,
      });
      break;

    case "context_retry":
      push({
        role: "system",
        content: `↻ Context retry (${event.reason}) · attempt ${event.attempt}/${event.maxAttempts}`,
        timestamp: event.timestamp,
      });
      break;

    default:
      break;
  }

  return next;
}

export function applyHarnessEvents(events: HarnessEvent[]): TranscriptState {
  let state = createEmptyTranscript();
  for (const event of events) {
    state = reduceHarnessEvent(state, event);
  }
  return state;
}
