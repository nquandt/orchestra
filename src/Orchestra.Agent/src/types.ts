/** Core message/tool shapes used by the agent loop and the Foundry provider. */

export type ContentBlock =
  | { type: "text"; text: string }
  | { type: "toolCall"; id: string; name: string; arguments: Record<string, unknown> };

/** Token usage for one assistant turn, as reported by the provider. */
export interface TokenUsage {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
}

export type Message =
  | { role: "user"; content: string }
  | { role: "assistant"; content: ContentBlock[]; stopReason: StopReason; errorMessage?: string; model?: string; usage?: TokenUsage }
  | { role: "toolResult"; toolCallId: string; content: string; isError: boolean };

export type StopReason = "stop" | "length" | "toolUse" | "error" | "aborted";

export interface ToolDefinition {
  name: string;
  description: string;
  /** JSON-schema `parameters` object (zod schemas are converted to this shape). */
  parameters: { type: "object"; properties: Record<string, unknown>; required?: string[] };
  execute: (args: Record<string, unknown>, ctx: ToolExecCtx) => Promise<ToolResult>;
}

export interface ToolExecCtx {
  cwd: string;
  toolCallId: string;
  onChunk?: (chunk: string) => void;
  signal?: AbortSignal;
}

export interface ToolResult {
  content: string;
  isError: boolean;
}

/**
 * What the agent is allowed to do, enforced by the tool set it is offered.
 * `agent` is the default and is exactly the pre-existing behavior.
 * Defined here rather than in the harness because `buildToolsForMode` is the
 * enforcement point and the layering rule is Agent → Harness.
 * See spec/openspecs/agent-modes.md.
 */
export type AgentMode = "agent" | "plan" | "ask";

export const AGENT_MODES: readonly AgentMode[] = ["agent", "plan", "ask"];

export function isAgentMode(value: unknown): value is AgentMode {
  return typeof value === "string" && (AGENT_MODES as readonly string[]).includes(value);
}

export interface ModelInfo {
  /** Foundry deployment name, used as the model id in requests. */
  id: string;
  /** Underlying model name (e.g. "claude-sonnet-4-5", "gpt-4o"). */
  name: string;
  publisher: string;
  contextWindow: number;
  maxTokens: number;
}
