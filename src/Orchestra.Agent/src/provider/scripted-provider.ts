import type { ContentBlock, Message, ModelInfo, StopReason, ToolDefinition } from "../types.js";
import type { ModelProvider, StreamTurnCallback } from "./model-provider.js";
import { TEST_MODEL } from "./test-model.js";

export interface ScriptStep {
  /** Assistant text emitted before tool calls (optional). */
  text?: string;
  toolCalls?: Array<{ id?: string; name: string; arguments: Record<string, unknown> }>;
  stopReason?: StopReason;
}

/**
 * Deterministic model provider for behavioral tests. Each `streamTurn` call
 * consumes the next step from the script — no network, no credits.
 */
export class ScriptedProvider implements ModelProvider {
  private stepIndex = 0;

  constructor(
    private readonly script: ScriptStep[],
    private readonly models: ModelInfo[] = [TEST_MODEL],
  ) {}

  reset(): void {
    this.stepIndex = 0;
  }

  get calls(): number {
    return this.stepIndex;
  }

  async listModels(): Promise<ModelInfo[]> {
    return [...this.models];
  }

  async streamTurn(
    model: ModelInfo,
    _systemPrompt: string,
    _messages: Message[],
    _tools: ToolDefinition[],
    onEvent: StreamTurnCallback,
    signal?: AbortSignal,
  ): Promise<Message & { role: "assistant" }> {
    if (signal?.aborted) {
      const err = new Error("Aborted");
      err.name = "AbortError";
      throw err;
    }

    const step = this.script[this.stepIndex++];
    if (!step) {
      // Streamed, not just returned. A real provider streams everything it says, and a
      // fixture that returns text it never streamed is not a weaker fixture — it is a
      // different one. The ACP parity gate found this: text that reaches `message_end`
      // without ever being a `text_delta` cannot cross a protocol where a message is
      // the sum of its chunks, so the fixture made a divergence that no real backend
      // could produce.
      const exhausted = "(script exhausted)";
      onEvent({ type: "text_delta", delta: exhausted });
      return {
        role: "assistant",
        content: [{ type: "text", text: exhausted }],
        stopReason: "stop",
        model: model.id,
      };
    }

    const content: ContentBlock[] = [];
    if (step.text) {
      content.push({ type: "text", text: step.text });
      onEvent({ type: "text_delta", delta: step.text });
    }

    const toolCalls = step.toolCalls ?? [];
    for (const [index, tc] of toolCalls.entries()) {
      const id = tc.id ?? `call_${this.stepIndex}_${index}_${tc.name}`;
      content.push({ type: "toolCall", id, name: tc.name, arguments: tc.arguments });
    }

    const stopReason = step.stopReason ?? (toolCalls.length > 0 ? "toolUse" : "stop");
    return { role: "assistant", content, stopReason, model: model.id };
  }
}
