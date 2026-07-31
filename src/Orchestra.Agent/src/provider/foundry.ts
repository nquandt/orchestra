/**
 * Azure Foundry client: deployment discovery + streaming chat, ported from
 * @nquandt/pi-azure-foundry (same endpoint shapes, same OpenAI/Anthropic wire
 * formats), with one deliberate improvement: a 429 response is detected via
 * the real HTTP status code and thrown as a typed RateLimitError carrying
 * `retryAfterMs` parsed from the Retry-After header, instead of being buried
 * in a generic error string the caller has to regex-match.
 */
import type { FoundryConfig, FoundryRateLimitConfig } from "../config/foundry-config.js";
import { makeTokenGetter } from "./foundry-auth.js";
import { ProviderHttpError, RateLimitError, parseRetryAfterMs, computeRateLimitDelayMs } from "./errors.js";
import type { ModelProvider, StreamTurnCallback } from "./model-provider.js";
import type { ContentBlock, Message, ModelInfo, StopReason, TokenUsage, ToolDefinition } from "../types.js";

interface Deployment {
  name: string;
  modelName?: string;
  modelPublisher?: string;
  capabilities?: { chat_completion?: string };
}

type ApiRoute =
  | { kind: "anthropic-messages" }
  | { kind: "openai-chat-completions"; tokenLimit: "max_tokens" | "max_completion_tokens" };

const MODEL_DEFAULTS: Record<string, { contextWindow: number; maxTokens: number; openaiTokenLimit?: "max_completion_tokens" }> = {
  "claude-sonnet-4-5": { contextWindow: 200000, maxTokens: 16384 },
  "claude-sonnet-4-6": { contextWindow: 200000, maxTokens: 16384 },
  "claude-haiku-4-5": { contextWindow: 200000, maxTokens: 16384 },
  "claude-opus-4-5": { contextWindow: 200000, maxTokens: 32000 },
  "gpt-5.4-nano": { contextWindow: 128000, maxTokens: 16384, openaiTokenLimit: "max_completion_tokens" },
  "gpt-4o": { contextWindow: 128000, maxTokens: 4096 },
  "gpt-4o-mini": { contextWindow: 128000, maxTokens: 4096 },
  "Kimi-K2.5": { contextWindow: 131072, maxTokens: 8192 },
  "Kimi-K2.6": { contextWindow: 131072, maxTokens: 8192 },
};
const FALLBACK = { contextWindow: 128000, maxTokens: 4096 };

function inferOpenAITokenLimit(modelName: string): "max_tokens" | "max_completion_tokens" {
  if (MODEL_DEFAULTS[modelName]?.openaiTokenLimit) return "max_completion_tokens";
  if (/^(gpt-5|o[1-9])([-.]|$)/i.test(modelName)) return "max_completion_tokens";
  return "max_tokens";
}

function resolveApiRoute(d: Deployment): ApiRoute {
  if (d.modelPublisher === "Anthropic") return { kind: "anthropic-messages" };
  const modelName = d.modelName ?? d.name;
  return { kind: "openai-chat-completions", tokenLimit: inferOpenAITokenLimit(modelName) };
}

export class FoundryClient implements ModelProvider {
  private readonly endpoint: string;
  private readonly getToken: () => Promise<string>;
  private readonly authType: "api-key" | "azure-identity";
  private readonly routes = new Map<string, ApiRoute>();
  private readonly rateLimit: FoundryRateLimitConfig;

  constructor(private readonly cfg: FoundryConfig) {
    this.endpoint = `https://${cfg.resourceId}.services.ai.azure.com/api/projects/${cfg.projectId}`;
    this.getToken = makeTokenGetter(cfg.auth);
    this.authType = cfg.auth.type;
    this.rateLimit = cfg.rateLimit ?? { maxRetries: 30, baseDelayMs: 8000, maxDelayMs: 90000 };
  }

  /** Discover chat-capable deployments in this Foundry project. */
  async listModels(): Promise<ModelInfo[]> {
    const url = `${this.endpoint}/deployments?api-version=v1`;
    const token = await this.getToken();
    const authHeaders: Record<string, string> =
      this.authType === "api-key" ? { "api-key": token } : { Authorization: `Bearer ${token}` };
    let response: Response;
    try {
      response = await fetch(url, { headers: authHeaders });
    } catch (err) {
      throw new Error(
        `Cannot reach Azure Foundry (${this.endpoint}). Check network/VPN and orca agent login. ${(err as Error).message}`,
      );
    }
    if (!response.ok) {
      const body = await response.text().catch(() => "");
      throw new ProviderHttpError(response.status, `Azure Foundry API ${response.status}: ${body.slice(0, 200)}`);
    }
    const data = (await response.json()) as { value?: Deployment[] };
    const deployments = (data.value ?? []).filter((d) => d.capabilities?.chat_completion === "true");
    return deployments.map((d) => {
      this.routes.set(d.name, resolveApiRoute(d));
      const modelName = d.modelName ?? d.name;
      const defaults = MODEL_DEFAULTS[modelName] ?? FALLBACK;
      return {
        id: d.name,
        name: modelName,
        publisher: d.modelPublisher ?? "unknown",
        contextWindow: defaults.contextWindow,
        maxTokens: defaults.maxTokens,
      };
    });
  }

  /**
   * Stream one assistant turn. Emits text/tool-call deltas via `onEvent` and
   * resolves with the final assistant Message. Throws RateLimitError on a
   * real HTTP 429 (with retryAfterMs when the server sends Retry-After).
   */
  async streamTurn(
    model: ModelInfo,
    systemPrompt: string,
    messages: Message[],
    tools: ToolDefinition[],
    onEvent: StreamTurnCallback,
    signal?: AbortSignal,
  ): Promise<Message & { role: "assistant" }> {
    const route = this.routes.get(model.id) ?? { kind: "openai-chat-completions" as const, tokenLimit: "max_tokens" as const };
    const token = await this.getToken();
    if (route.kind === "anthropic-messages") {
      return this.streamAnthropic(model, systemPrompt, messages, tools, token, onEvent, signal);
    }
    return this.streamOpenAI(model, systemPrompt, messages, tools, token, route, onEvent, signal);
  }

  private async request(url: string, headers: Record<string, string>, body: unknown, signal?: AbortSignal): Promise<Response> {
    let attempt = 0;
    while (true) {
      const response = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...headers },
        body: JSON.stringify(body),
        signal,
      });
      if (response.status !== 429) {
        if (!response.ok) {
          const text = await response.text().catch(() => "");
          throw new ProviderHttpError(response.status, `Azure Foundry ${response.status}: ${text.slice(0, 500)}`);
        }
        if (!response.body) throw new Error("No response body");
        return response;
      }

      const retryAfterMs = parseRetryAfterMs(response.headers.get("retry-after"));
      const text = await response.text().catch(() => "");
      const message = `Azure Foundry 429: ${text.slice(0, 300)}`;
      if (attempt >= this.rateLimit.maxRetries) {
        throw new RateLimitError(message, retryAfterMs);
      }

      attempt++;
      const delayMs = computeRateLimitDelayMs({
        retryAfterMs,
        attempt,
        baseDelayMs: this.rateLimit.baseDelayMs,
        maxDelayMs: this.rateLimit.maxDelayMs,
      });
      await this.rateLimit.onRateLimited?.({ attempt, delayMs, error: message });
      await sleep(delayMs);
    }
  }

  private async streamOpenAI(
    model: ModelInfo,
    systemPrompt: string,
    messages: Message[],
    tools: ToolDefinition[],
    token: string,
    route: { tokenLimit: "max_tokens" | "max_completion_tokens" },
    onEvent: StreamTurnCallback,
    signal?: AbortSignal,
  ): Promise<Message & { role: "assistant" }> {
    const url = `${new URL(this.endpoint).origin}/openai/deployments/${model.id}/chat/completions?api-version=2024-10-21`;
    const body: Record<string, unknown> = {
      messages: toOpenAIMessages(systemPrompt, messages),
      [route.tokenLimit]: model.maxTokens,
      stream: true,
      stream_options: { include_usage: true },
    };
    if (tools.length) body.tools = toOpenAITools(tools);
    const authHeaders: Record<string, string> =
      this.authType === "api-key" ? { "api-key": token } : { Authorization: `Bearer ${token}` };
    const response = await this.request(url, authHeaders, body, signal);

    const content: ContentBlock[] = [];
    let stopReason: StopReason = "stop";
    const tcIndexToContentIdx = new Map<number, number>();
    const tcJsonBufs = new Map<number, string>();
    const tcIds = new Map<number, string>();
    let usage: TokenUsage | undefined;

    for await (const data of parseSSE(response.body!.getReader())) {
      let chunk: any;
      try {
        chunk = JSON.parse(data);
      } catch {
        continue;
      }
      if (chunk.usage) {
        usage = {
          inputTokens: chunk.usage.prompt_tokens ?? 0,
          outputTokens: chunk.usage.completion_tokens ?? 0,
          cacheReadTokens: chunk.usage.prompt_tokens_details?.cached_tokens,
        };
      }
      const choice = chunk.choices?.[0];
      if (!choice?.delta) continue;
      const delta = choice.delta;
      if (typeof delta.content === "string" && delta.content) {
        let idx = content.findIndex((b) => b.type === "text");
        if (idx === -1) {
          content.push({ type: "text", text: "" });
          idx = content.length - 1;
        }
        (content[idx] as { type: "text"; text: string }).text += delta.content;
        onEvent({ type: "text_delta", delta: delta.content });
      }
      if (delta.tool_calls) {
        for (const tc of delta.tool_calls) {
          const tci = tc.index ?? 0;
          if (tc.id) {
            content.push({ type: "toolCall", id: tc.id, name: tc.function?.name ?? "", arguments: {} });
            tcIndexToContentIdx.set(tci, content.length - 1);
            tcJsonBufs.set(tci, "");
            tcIds.set(tci, tc.id);
          }
          if (tc.function?.arguments) {
            const buf = (tcJsonBufs.get(tci) ?? "") + tc.function.arguments;
            tcJsonBufs.set(tci, buf);
            const ci = tcIndexToContentIdx.get(tci);
            if (ci !== undefined) {
              const block = content[ci] as { type: "toolCall"; arguments: Record<string, unknown> };
              try {
                block.arguments = JSON.parse(buf);
              } catch {}
            }
            onEvent({ type: "toolcall_delta", toolCallId: tcIds.get(tci) ?? "", delta: tc.function.arguments });
          }
        }
      }
      if (choice.finish_reason === "stop") stopReason = "stop";
      else if (choice.finish_reason === "length") stopReason = "length";
      else if (choice.finish_reason === "tool_calls") stopReason = "toolUse";
    }

    return { role: "assistant", content, stopReason, model: model.id, usage };
  }

  private async streamAnthropic(
    model: ModelInfo,
    systemPrompt: string,
    messages: Message[],
    tools: ToolDefinition[],
    token: string,
    onEvent: StreamTurnCallback,
    signal?: AbortSignal,
  ): Promise<Message & { role: "assistant" }> {
    const url = `${new URL(this.endpoint).origin}/anthropic/v1/messages`;
    const body: Record<string, unknown> = {
      model: model.id,
      messages: toAnthropicMessages(messages),
      max_tokens: model.maxTokens,
      stream: true,
    };
    if (systemPrompt) body.system = systemPrompt;
    if (tools.length) body.tools = toAnthropicTools(tools);
    // Anthropic route on Azure Foundry always uses Bearer, even for api-key auth.
    const response = await this.request(
      url,
      { Authorization: `Bearer ${token}`, "anthropic-version": "2023-06-01" },
      body,
      signal,
    );

    const content: ContentBlock[] = [];
    let stopReason: StopReason = "stop";
    const blockIndices = new Map<number, number>();
    const tcJsonBufs = new Map<number, string>();
    let usage: TokenUsage | undefined;

    for await (const data of parseSSE(response.body!.getReader())) {
      let event: any;
      try {
        event = JSON.parse(data);
      } catch {
        continue;
      }
      if (event.type === "message_start") {
        const u = event.message?.usage;
        if (u) {
          usage = {
            inputTokens: u.input_tokens ?? 0,
            outputTokens: u.output_tokens ?? 0,
            cacheReadTokens: u.cache_read_input_tokens,
            cacheWriteTokens: u.cache_creation_input_tokens,
          };
        }
      }
      if (event.type === "content_block_start") {
        const cb = event.content_block;
        if (cb.type === "text") {
          content.push({ type: "text", text: "" });
          blockIndices.set(event.index, content.length - 1);
        } else if (cb.type === "tool_use") {
          content.push({ type: "toolCall", id: cb.id, name: cb.name, arguments: {} });
          blockIndices.set(event.index, content.length - 1);
          tcJsonBufs.set(event.index, "");
        }
      }
      if (event.type === "content_block_delta") {
        const ci = blockIndices.get(event.index);
        if (ci === undefined) continue;
        const block = content[ci];
        const d = event.delta;
        if (d.type === "text_delta" && block.type === "text") {
          block.text += d.text;
          onEvent({ type: "text_delta", delta: d.text });
        } else if (d.type === "input_json_delta" && block.type === "toolCall") {
          const buf = (tcJsonBufs.get(event.index) ?? "") + d.partial_json;
          tcJsonBufs.set(event.index, buf);
          try {
            block.arguments = JSON.parse(buf);
          } catch {}
          onEvent({ type: "toolcall_delta", toolCallId: block.id, delta: d.partial_json });
        }
      }
      if (event.type === "message_delta") {
        const sr = event.delta?.stop_reason;
        if (sr === "end_turn" || sr === "stop_sequence") stopReason = "stop";
        else if (sr === "max_tokens") stopReason = "length";
        else if (sr === "tool_use") stopReason = "toolUse";
        if (event.usage?.output_tokens !== undefined && usage) {
          usage = { ...usage, outputTokens: event.usage.output_tokens };
        }
      }
    }

    return { role: "assistant", content, stopReason, model: model.id, usage };
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function* parseSSE(reader: any): AsyncGenerator<string> {
  const decoder = new TextDecoder();
  let buffer = "";
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split("\n");
    buffer = lines.pop() ?? "";
    for (const line of lines) {
      const trimmed = line.trim();
      if (trimmed.startsWith("data: ")) {
        const data = trimmed.slice(6);
        if (data === "[DONE]") return;
        yield data;
      }
    }
  }
}

function toOpenAIMessages(systemPrompt: string, messages: Message[]): unknown[] {
  const out: unknown[] = [];
  if (systemPrompt) out.push({ role: "system", content: systemPrompt });
  for (const msg of messages) {
    if (msg.role === "user") {
      out.push({ role: "user", content: msg.content });
    } else if (msg.role === "assistant") {
      const text = msg.content.filter((b) => b.type === "text").map((b) => (b as { text: string }).text).join("\n");
      const tcs = msg.content
        .filter((b) => b.type === "toolCall")
        .map((b) => {
          const tc = b as { id: string; name: string; arguments: Record<string, unknown> };
          return { id: tc.id, type: "function", function: { name: tc.name, arguments: JSON.stringify(tc.arguments) } };
        });
      const entry: Record<string, unknown> = { role: "assistant" };
      if (text) entry.content = text;
      if (tcs.length) entry.tool_calls = tcs;
      out.push(entry);
    } else if (msg.role === "toolResult") {
      out.push({ role: "tool", tool_call_id: msg.toolCallId, content: msg.content });
    }
  }
  return out;
}

function toOpenAITools(tools: ToolDefinition[]): unknown[] {
  return tools.map((t) => ({ type: "function", function: { name: t.name, description: t.description, parameters: t.parameters } }));
}

function toAnthropicMessages(messages: Message[]): unknown[] {
  const out: unknown[] = [];
  for (const msg of messages) {
    if (msg.role === "user") {
      out.push({ role: "user", content: msg.content });
    } else if (msg.role === "assistant") {
      const blocks: unknown[] = [];
      for (const b of msg.content) {
        if (b.type === "text" && b.text.trim()) blocks.push({ type: "text", text: b.text });
        if (b.type === "toolCall") blocks.push({ type: "tool_use", id: b.id, name: b.name, input: b.arguments });
      }
      if (blocks.length) out.push({ role: "assistant", content: blocks });
    } else if (msg.role === "toolResult") {
      out.push({ role: "user", content: [{ type: "tool_result", tool_use_id: msg.toolCallId, content: msg.content, is_error: msg.isError }] });
    }
  }
  return out;
}

function toAnthropicTools(tools: ToolDefinition[]): unknown[] {
  return tools.map((t) => ({
    name: t.name,
    description: t.description,
    input_schema: { type: "object", properties: t.parameters.properties ?? {}, required: t.parameters.required ?? [] },
  }));
}
