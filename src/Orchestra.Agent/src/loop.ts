import type { ModelProvider } from "./provider/model-provider.js";
import type { Message, ModelInfo, ToolDefinition } from "./types.js";
import type { AgentEvent, AgentEventHandler } from "./events.js";
import { composeContext, CONTEXT } from "./context/compose.js";
import { maybeCompressHistory, needsCompression } from "./context/compress.js";
import { COMPOSE_FILL_RATIO, estimateMessagesTokens, estimateTextTokens, estimateToolsTokens } from "./context/estimate.js";
import type { SessionMemory } from "./context/types.js";

/**
 * The message a turn reports when it runs out of tool steps.
 *
 * Exported because the ACP client has to reproduce it byte for byte when translating
 * a `max_turn_requests` stop reason back into an `agent_end`. Two copies of this
 * string would drift, and the drift would only ever show up as a parity failure
 * nobody could attribute.
 */
export function stepLimitMessage(maxSteps: number): string {
  return `Turn stopped after ${maxSteps} tool steps without finishing. Try a more specific prompt or use /model to switch to a stronger model.`;
}

export interface LoopState {
  cwd: string;
  client: ModelProvider;
  model: ModelInfo;
  systemPrompt: string;
  tools: ToolDefinition[];
  history: Message[];
  memory: SessionMemory;
  maxSteps: number;
  handlers: Set<AgentEventHandler>;
  abortController: AbortController | null;
}

async function emit(state: LoopState, event: AgentEvent): Promise<void> {
  for (const handler of state.handlers) {
    await handler(event);
  }
}

async function compressIfNeeded(state: LoopState): Promise<void> {
  const memory = await maybeCompressHistory(
    {
      history: state.history,
      memory: state.memory,
      client: state.client,
      model: state.model,
      systemPrompt: state.systemPrompt,
      tools: state.tools,
      abortSignal: state.abortController?.signal,
    },
    (event) => emit(state, event),
  );
  if (memory) state.memory = memory;
}

/**
 * Runs one turn (bounded by turn_start/turn_end) to completion, including all
 * tool-calling steps within it. A turn ends when the model stops requesting
 * tool calls, errors, or is aborted — this is the granularity a caller's
 * prompt()/steer() call represents.
 */
export async function runTurn(state: LoopState, promptText: string): Promise<void> {
  state.history.push({ role: "user", content: promptText });
  const turnAnchorIndex = state.history.length - 1;
  const sessionUserPrompt = state.memory.sessionUserPrompt ?? promptText;
  const sessionAnchorIndex = state.memory.sessionAnchorIndex ?? turnAnchorIndex;
  state.abortController = new AbortController();

  const isFirstTurn = turnAnchorIndex === sessionAnchorIndex;
  state.memory = {
    ...state.memory,
    sessionUserPrompt,
    sessionAnchorIndex,
    turnUserPrompt: promptText,
    turnAnchorIndex,
    // Only seed the fold pointer on the first turn. Follow-ups keep full history
    // until token-pressure compression actually folds work into the summary.
    ...(isFirstTurn ? { lastFoldedMessageCount: turnAnchorIndex + 1 } : {}),
  };

  await emit(state, { type: "turn_start", timestamp: Date.now() });

  let steps = 0;
  const allMessages: Message[] = [];
  let lastAssistant: (Message & { role: "assistant" }) | null = null;

  let contextRetryAttempts = 0;
  try {
    while (steps < state.maxSteps) {
      steps++;

      if (
        needsCompression({
          history: state.history,
          memory: state.memory,
          client: state.client,
          model: state.model,
          systemPrompt: state.systemPrompt,
          tools: state.tools,
        })
      ) {
        await compressIfNeeded(state);
      }

      let composed = composeContext({
        systemPrompt: state.systemPrompt,
        memory: state.memory,
        history: state.history,
        model: state.model,
        options: { tools: state.tools },
      });
      await emit(state, {
        type: "context_compose",
        timestamp: Date.now(),
        recentIncludedCount: composed.recentIncludedCount,
        thresholdUsed: COMPOSE_FILL_RATIO,
        estimatedInputTokens:
          estimateMessagesTokens(composed.composedMessages) +
          estimateTextTokens(state.systemPrompt) +
          estimateToolsTokens(state.tools),
        contextWindow: state.model.contextWindow,
      });

      const assistant = await state.client.streamTurn(
        state.model,
        state.systemPrompt,
        composed.composedMessages,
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

      if (assistant.stopReason === "length") {
        if (contextRetryAttempts < CONTEXT.MAX_CONTEXT_RETRIES) {
          contextRetryAttempts++;
          await emit(state, {
            type: "context_retry",
            timestamp: Date.now(),
            reason: "length",
            attempt: contextRetryAttempts,
            maxAttempts: CONTEXT.MAX_CONTEXT_RETRIES,
          });

          await compressIfNeeded(state);

          // Remove the length-failed assistant message from history so the retry
          // actually re-attempts the same step with updated composed context.
          state.history.pop();
          allMessages.pop();
          lastAssistant = null;
          continue;
        }
      }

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
          let result: { content: string; isError: boolean };
          try {
            result = await tool.execute(call.arguments, {
              cwd: state.cwd,
              toolCallId: call.id,
              signal: state.abortController.signal,
              onChunk: (chunk) => void emit(state, { type: "tool_execution_update", toolCallId: call.id, output: chunk }),
            });
          } catch (err) {
            result = {
              content: `Error executing ${call.name}: ${(err as Error).message ?? String(err)}`,
              isError: true,
            };
          }
          resultText = result.content;
          isError = result.isError;
        }

        const toolResult: Message = { role: "toolResult", toolCallId: call.id, content: resultText, isError };
        state.history.push(toolResult);
        allMessages.push(toolResult);
        await emit(state, { type: "tool_execution_end", toolCallId: call.id, toolName: call.name, result: resultText, isError });
      }
    }

    const hitStepLimit = steps >= state.maxSteps && lastAssistant?.stopReason === "toolUse";
    const hasError = lastAssistant?.stopReason === "error";
    await emit(state, {
      type: "agent_end",
      messages: allMessages,
      hitStepLimit,
      error: hasError
        ? lastAssistant?.errorMessage
        : hitStepLimit
          ? stepLimitMessage(state.maxSteps)
          : undefined,
      isError: hasError,
    });
  } catch (err) {
    // RateLimitError and other provider errors propagate to the caller of
    // prompt()/steer() rather than being swallowed into a synthetic agent_end
    // — the caller (Worker) decides retry policy.
    throw err;
  } finally {
    await emit(state, {
      type: "memory_snapshot",
      timestamp: Date.now(),
      memory: { ...state.memory },
    });
    await emit(state, { type: "turn_end", timestamp: Date.now() });
    state.abortController = null;
  }
}
