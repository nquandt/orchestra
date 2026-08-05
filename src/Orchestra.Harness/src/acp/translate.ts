import {
  contentBlockText,
  readOrchestraUsage,
  stepLimitMessage,
  type AcpPlanEntry,
  type AcpSessionUpdate,
  type AcpStopReason,
  type AcpToolCallContent,
} from "@orchestra/agent";
import type { AgentEvent, ContentBlock, Message, ModelInfo, TokenUsage } from "@orchestra/agent";

type StopReasonLike = "stop" | "length" | "toolUse" | "error" | "aborted";

/**
 * A failed turn. An object rather than a string so that "the turn failed" survives a
 * provider that failed without saying why — `{ message: "" }` is a failure,
 * `undefined` is a success, and the two can never be confused.
 */
export interface TurnFailure {
  message: string;
}

/**
 * ACP `session/update` → `AgentEvent`.
 *
 * The target is `AgentEvent`, not `HarnessEvent`, and that is the whole design: the
 * executor stands exactly where the in-process `AgentSession` stood, so it speaks that
 * session's vocabulary and `AgentHarness` decorates with `turnId` and lifecycle exactly
 * as it does today. That is what lets the parity test be an equality assertion instead
 * of a similarity judgement.
 *
 * ACP has no `message_end`, no `turn_start`/`turn_end` and no `agent_end`; a turn's
 * outcome arrives in the `session/prompt` *reply*. So this class reconstructs those
 * from the chunk stream. It reconstructs them **generically** — from text chunks and
 * tool-call updates that any ACP agent sends — rather than from anything Orchestra's
 * own agent smuggles across, because a reconstruction that only works for our agent
 * would make the parity gate pass while proving nothing.
 *
 * Every emit is awaited. The in-process loop awaits each handler in turn, and the
 * harness's own `agentEnded` guard depends on that ordering: emitting without awaiting
 * lets a `turn_end` overtake the `agent_end` that is supposed to suppress it, which
 * showed up as two extra events in the parity stream.
 */
export class AcpTurnTranslator {
  private readonly emit: (event: AgentEvent) => Promise<void>;
  private readonly model: ModelInfo;
  private readonly maxSteps: number;

  /** Text accumulated for the assistant message currently being streamed. */
  private pendingText = "";
  /**
   * Tool calls announced but not yet opened.
   *
   * Held back by one update on purpose. In-process, `message_end` fires *before* the
   * first tool runs and the assistant message carries every `toolCall` block of that
   * step. ACP announces each call as its own update with no grouping, so the group is
   * only known to be complete once a non-`tool_call` update arrives — buffering until
   * then reproduces both the ordering and the grouping without guessing.
   */
  private buffered: Array<{ id: string; name: string; arguments: Record<string, unknown> }> = [];
  /** Tool names by id, so a `tool_call_update` can report the name its start carried. */
  private readonly toolNames = new Map<string, string>();
  /** Every message of this turn, in order — `agent_end.messages` must match in-process. */
  private turnMessages: Message[] = [];
  private started = false;
  /** Token usage from the last usage_update, attached to the message this turn closes with. */
  private pendingUsage?: TokenUsage;

  constructor(opts: {
    emit: (event: AgentEvent) => Promise<void>;
    model: ModelInfo;
    maxSteps: number;
  }) {
    this.emit = opts.emit;
    this.model = opts.model;
    this.maxSteps = opts.maxSteps;
  }

  /** Called when `session/prompt` is sent, before any update can arrive. */
  async beginTurn(): Promise<void> {
    this.pendingText = "";
    this.buffered = [];
    this.toolNames.clear();
    this.turnMessages = [];
    this.started = true;
    await this.emit({ type: "turn_start", timestamp: Date.now() });
  }

  async handle(update: AcpSessionUpdate): Promise<void> {
    switch (update.sessionUpdate) {
      case "agent_message_chunk": {
        await this.openBufferedToolCalls();
        const delta = contentBlockText(
          (update as { content?: Parameters<typeof contentBlockText>[0] }).content,
        );
        if (!delta) break;
        this.pendingText += delta;
        await this.emit({
          type: "message_update",
          assistantMessageEvent: { type: "text_delta", delta, partial: { model: this.model.id } },
        });
        break;
      }

      case "tool_call": {
        const u = update as { toolCallId: string; title: string; rawInput?: unknown };
        this.toolNames.set(u.toolCallId, u.title);
        this.buffered.push({
          id: u.toolCallId,
          name: u.title,
          arguments: (u.rawInput ?? {}) as Record<string, unknown>,
        });
        break;
      }

      case "tool_call_update": {
        await this.openBufferedToolCalls();
        const u = update as {
          toolCallId: string;
          title?: string | null;
          status?: string;
          content?: AcpToolCallContent[] | null;
        };
        const name = u.title || this.toolNames.get(u.toolCallId) || "";
        const text = toolContentText(u.content);
        if (u.status === "completed" || u.status === "failed") {
          const isError = u.status === "failed";
          this.turnMessages.push({
            role: "toolResult",
            toolCallId: u.toolCallId,
            content: text,
            isError,
          });
          await this.emit({
            type: "tool_execution_end",
            toolCallId: u.toolCallId,
            toolName: name,
            result: text,
            isError,
          });
        } else if (text) {
          await this.emit({
            type: "tool_execution_update",
            toolCallId: u.toolCallId,
            output: text,
          });
        }
        break;
      }

      case "usage_update": {
        const u = update as { used?: number; size?: number; _meta?: unknown };
        const meta = readOrchestraUsage(u._meta);

        // Spend accounting. The Processor accumulates Jobs.InputTokens/CostUsd from
        // `message.usage`, so this is stashed and attached to the assistant message this turn
        // closes with. Without it every ACP session reports zero spend — a governance control
        // that fails open, and the reason this had to land before ACP could be a default.
        if (meta.tokens) this.pendingUsage = meta.tokens;

        // The transcript's context indicator. `context_compose` is in-process-only telemetry, but
        // ACP models the same fact as `used`/`size`, so it round-trips after all — one fewer
        // declared divergence than phase 1 had.
        if (typeof u.used === "number" && typeof u.size === "number" && u.size > 0) {
          await this.emit({
            type: "context_compose",
            timestamp: Date.now(),
            recentIncludedCount: meta.recentIncludedCount ?? 0,
            thresholdUsed: 0,
            estimatedInputTokens: u.used,
            contextWindow: u.size,
          });
        }
        break;
      }

      // Deliberately dropped. `user_message_chunk` echoes what we just sent, and
      // `agent_thought_chunk` has no HarnessEvent it could become — the binding
      // constraint is that this adapter may not emit an event type the Orca harness
      // cannot also produce, or one transcript UI would have to serve two vocabularies.
      case "user_message_chunk":
      case "agent_thought_chunk":
      default:
        break;
    }
  }

  /**
   * Close the turn from the `session/prompt` reply, emitting the events ACP has no
   * updates for. `rpcError` carries a failed turn — which is how any ACP agent reports
   * one, and how our server reports a provider error that did not throw.
   *
   * `turn_end` is emitted last, after `agent_end`, matching `loop.ts`. The harness
   * suppresses it via its `agentEnded` guard; emitting it anyway keeps this executor
   * honest to the `AgentSession` contract rather than to one consumer of it.
   */
  async endTurn(stopReason: AcpStopReason | null, failure?: TurnFailure): Promise<void> {
    if (!this.started) return;
    this.started = false;

    await this.openBufferedToolCalls();

    const hitStepLimit = stopReason === "max_turn_requests";
    // `failure` is a presence flag, not a truthy string. A provider can fail with no
    // message at all, and testing the message would silently reclassify that turn as a
    // success — which is exactly the kind of control that looks identical whether or
    // not it fires.
    await this.closeAssistantMessage(
      failure ? "error" : stopReason === "cancelled" ? "aborted" : "stop",
      failure?.message || undefined,
    );

    await this.emit({
      type: "agent_end",
      messages: this.turnMessages,
      hitStepLimit,
      error: failure
        ? failure.message || undefined
        : hitStepLimit
          ? stepLimitMessage(this.maxSteps)
          : undefined,
      isError: Boolean(failure),
    });
    await this.emit({ type: "turn_end", timestamp: Date.now() });
  }

  /**
   * Flush buffered tool calls: close the assistant message that requested them (which
   * must carry their `toolCall` blocks), then open each one. Order matters — in-process
   * this is `message_end` followed by `tool_execution_start`.
   */
  private async openBufferedToolCalls(): Promise<void> {
    if (this.buffered.length === 0) return;
    const calls = this.buffered;
    this.buffered = [];
    await this.closeAssistantMessage("toolUse", undefined, calls);
    for (const call of calls) {
      await this.emit({
        type: "tool_execution_start",
        toolCallId: call.id,
        toolName: call.name,
        args: call.arguments,
      });
    }
  }

  /**
   * Emit the accumulated text (plus any tool calls) as one assistant message, matching
   * what `loop.ts` pushes into history at the same point.
   *
   * An empty message is not emitted: the in-process loop only ever pushes a message the
   * provider actually returned, and inventing one here would put an event in the ACP
   * stream that the reference stream does not have.
   */
  private async closeAssistantMessage(
    stopReason: StopReasonLike,
    errorMessage?: string,
    toolCalls: Array<{ id: string; name: string; arguments: Record<string, unknown> }> = [],
  ): Promise<void> {
    if (!this.pendingText && toolCalls.length === 0) return;

    const content: ContentBlock[] = [];
    if (this.pendingText) content.push({ type: "text", text: this.pendingText });
    for (const call of toolCalls) {
      content.push({ type: "toolCall", id: call.id, name: call.name, arguments: call.arguments });
    }

    const message: Message = {
      role: "assistant",
      content,
      stopReason,
      model: this.model.id,
      ...(errorMessage ? { errorMessage } : {}),
      ...(this.pendingUsage ? { usage: this.pendingUsage } : {}),
    };
    this.pendingUsage = undefined;
    this.turnMessages.push(message);
    this.pendingText = "";
    await this.emit({ type: "message_end", message });
  }
}

/** Concatenate the text of a tool call's content blocks; non-text variants are skipped. */
export function toolContentText(content: AcpToolCallContent[] | null | undefined): string {
  if (!content) return "";
  return content
    .map((item) =>
      item.type === "content"
        ? contentBlockText((item as { content?: Parameters<typeof contentBlockText>[0] }).content)
        : "",
    )
    .join("");
}

/** ACP plan entries are already the shape `harness.plan` carries — identity, by design. */
export function planEntries(update: AcpSessionUpdate): AcpPlanEntry[] | null {
  if (update.sessionUpdate !== "plan") return null;
  const entries = (update as { entries?: unknown }).entries;
  return Array.isArray(entries) ? (entries as AcpPlanEntry[]) : [];
}
