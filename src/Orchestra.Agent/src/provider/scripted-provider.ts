import { writeFileSync } from "node:fs";
import type { ContentBlock, Message, ModelInfo, StopReason, TokenUsage, ToolDefinition } from "../types.js";
import type { ModelProvider, StreamTurnCallback } from "./model-provider.js";
import { TEST_MODEL } from "./test-model.js";

export interface ScriptStep {
  /** Assistant text emitted before tool calls (optional). */
  text?: string;
  toolCalls?: Array<{ id?: string; name: string; arguments: Record<string, unknown> }>;
  stopReason?: StopReason;
  /** Token usage to report, as a real provider does. Drives spend accounting in tests. */
  usage?: TokenUsage;
}

/**
 * Deterministic model provider for behavioral tests. Each `streamTurn` call
 * consumes the next step from the script — no network, no credits.
 */
export class ScriptedProvider implements ModelProvider {
  private stepIndex = 0;
  /**
   * The system prompt of the most recent turn.
   *
   * Recorded because this provider ignores it, and *that* is what hid a real bug: the ACP
   * executor discarded the harness-composed system prompt entirely, so an `orca-acp` session
   * ran with no worker directives, no AGENTS.md and no mode directive — and the parity gate
   * could not see it, because neither side's fake model reads the prompt. Exposing it lets a
   * test assert the prompt actually crossed the protocol.
   */
  lastSystemPrompt: string | null = null;

  /** The composed message history of the most recent turn. Same rationale as `lastSystemPrompt`. */
  lastMessages: Message[] = [];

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
    systemPrompt: string,
    messages: Message[],
    _tools: ToolDefinition[],
    onEvent: StreamTurnCallback,
    signal?: AbortSignal,
  ): Promise<Message & { role: "assistant" }> {
    this.lastSystemPrompt = systemPrompt;
    this.lastMessages = messages;
    // When this provider runs inside `orchestra-agent acp`, the parent process cannot read the
    // field above — a subprocess is the whole point. Writing it out lets the parity suite compare
    // the prompt the *subprocess* received against the one the in-process run received, which is
    // the assertion that would have caught the prompt being dropped at the protocol boundary.
    const dumpPath = process.env.ORCHESTRA_SCRIPTED_PROMPT_DUMP;
    if (dumpPath) {
      try {
        writeFileSync(dumpPath, systemPrompt, "utf8");
      } catch {
        // A test seam must never take down the session it is observing.
      }
    }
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
    return {
      role: "assistant",
      content,
      stopReason,
      model: model.id,
      ...(step.usage ? { usage: step.usage } : {}),
    };
  }
}
