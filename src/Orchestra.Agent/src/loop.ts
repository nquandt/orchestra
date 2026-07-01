import type { FoundryClient } from "./provider/foundry.js";
import type { Message, ModelInfo, ToolDefinition } from "./types.js";
import type { AgentEvent, AgentEventHandler } from "./events.js";

export interface LoopState {
  cwd: string;
  client: FoundryClient;
  model: ModelInfo;
  systemPrompt: string;
  tools: ToolDefinition[];
  history: Message[];
  maxSteps: number;
  handlers: Set<AgentEventHandler>;
  abortController: AbortController | null;
}

async function emit(state: LoopState, event: AgentEvent): Promise<void> {
  for (const handler of state.handlers) {
    await handler(event);
  }
}

/**
 * Runs one turn (bounded by turn_start/turn_end) to completion, including all
 * tool-calling steps within it. A turn ends when the model stops requesting
 * tool calls, errors, or is aborted — this is the granularity a caller's
 * prompt()/steer() call represents.
 */
export async function runTurn(state: LoopState, promptText: string): Promise<void> {
  state.history.push({ role: "user", content: promptText });
  state.abortController = new AbortController();

  await emit(state, { type: "turn_start", timestamp: Date.now() });

  let steps = 0;
  const allMessages: Message[] = [];
  let lastAssistant: (Message & { role: "assistant" }) | null = null;

  try {
    while (steps < state.maxSteps) {
      steps++;
      const assistant = await state.client.streamTurn(
        state.model,
        state.systemPrompt,
        state.history,
        state.tools,
        (e) => {
          if (e.type === "text_delta") {
            void emit(state, {
              type: "message_update",
              assistantMessageEvent: { type: "text_delta", delta: e.delta, partial: { model: state.model.id } },
            });
          }
        },
        state.abortController.signal,
      );

      lastAssistant = assistant;
      state.history.push(assistant);
      allMessages.push(assistant);
      await emit(state, { type: "message_end", message: assistant });

      if (assistant.stopReason !== "toolUse") break;

      const toolCalls = assistant.content.filter((b) => b.type === "toolCall") as Array<{
        type: "toolCall";
        id: string;
        name: string;
        arguments: Record<string, unknown>;
      }>;
      if (toolCalls.length === 0) break;

      for (const call of toolCalls) {
        await emit(state, {
          type: "tool_execution_start",
          toolCallId: call.id,
          toolName: call.name,
          args: call.arguments,
        });

        const tool = state.tools.find((t) => t.name === call.name);
        let resultText: string;
        let isError: boolean;
        if (!tool) {
          resultText = `Error: unknown tool "${call.name}"`;
          isError = true;
        } else {
          const result = await tool.execute(call.arguments, {
            cwd: state.cwd,
            toolCallId: call.id,
            signal: state.abortController.signal,
            onChunk: (chunk) => void emit(state, { type: "tool_execution_update", toolCallId: call.id, output: chunk }),
          });
          resultText = result.content;
          isError = result.isError;
        }

        const toolResult: Message = { role: "toolResult", toolCallId: call.id, content: resultText, isError };
        state.history.push(toolResult);
        allMessages.push(toolResult);
        await emit(state, { type: "tool_execution_end", toolCallId: call.id, toolName: call.name, result: resultText, isError });
      }
    }

    const hasError = lastAssistant?.stopReason === "error";
    await emit(state, {
      type: "agent_end",
      messages: allMessages,
      error: hasError ? lastAssistant?.errorMessage : undefined,
      isError: hasError,
    });
  } catch (err) {
    // RateLimitError and other provider errors propagate to the caller of
    // prompt()/steer() rather than being swallowed into a synthetic agent_end
    // — the caller (Worker) decides retry policy.
    throw err;
  } finally {
    await emit(state, { type: "turn_end", timestamp: Date.now() });
    state.abortController = null;
  }
}
