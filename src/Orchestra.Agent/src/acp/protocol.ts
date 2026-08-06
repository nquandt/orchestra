/**
 * Agent Client Protocol wire types — JSON-RPC 2.0 framed as NDJSON over stdio.
 *
 * Transcribed from the published schema (schema/v1/schema.json in
 * agentclientprotocol/agent-client-protocol), not from prose. Three fields that a
 * paraphrase gets wrong and that would have failed silently against a real agent:
 * the session-update discriminator is `sessionUpdate` (not `kind`), stop reasons are
 * snake_case (`end_turn`, not `Completed`), and a plan entry is
 * `{content, priority, status}` (not `{summary, status}`).
 *
 * Deliberately a subset. Only what Orchestra sends or understands is modelled;
 * unmodelled members of a union are carried as `unknown` and ignored rather than
 * being rejected, because an agent is free to send more than we consume.
 */

/** Bumped only for breaking changes; everything else is negotiated by capabilities. */
export const ACP_PROTOCOL_VERSION = 1;

export const ACP_METHODS = {
  initialize: "initialize",
  sessionNew: "session/new",
  sessionPrompt: "session/prompt",
  sessionCancel: "session/cancel",
  sessionSetMode: "session/set_mode",
  sessionSetConfigOption: "session/set_config_option",
  sessionUpdate: "session/update",
} as const;

/**
 * Our namespace inside ACP's `_meta`.
 *
 * `_meta` is the protocol's sanctioned extension point — "reserved by ACP to allow clients and
 * agents to attach additional metadata … Implementations MUST NOT make assumptions about values
 * at these keys" — so a vendor-prefixed key is the correct way to carry something the protocol
 * does not model. Everything sent under it must degrade to today's behavior when the agent on the
 * other end ignores it, which an agent that is not ours will.
 */
export const ORCHESTRA_META = "orchestra.dev/session" as const;

/**
 * What Orchestra hands an agent at `session/new` that ACP has no field for.
 *
 * **The impedance mismatch this exists to bridge:** ACP assumes the *agent* owns session
 * persistence — `session/load` and `session/resume` both hand the agent a `sessionId` and expect it
 * to replay the conversation it already has. Orchestra owns session state in `JobEvents`, and a
 * resumed session gets a **fresh sandbox** with no history at all, so there is nothing for the
 * agent to load. The history has to travel client → agent, and the protocol has no field for that.
 *
 * The same applies to the system prompt: `AgentHarness` composes it from the worker profile,
 * `AGENTS.md`, the validation directive, the agent definition and the mode directive. An agent that
 * supplies its own prompt ignores this and behaves as documented in acp-harness.md's non-goals.
 */
export interface OrchestraSessionMeta {
  /** Composed by the harness. An agent with its own prompt ignores it. */
  systemPrompt?: string;
  /** Restored conversation history when resuming. Same shape as `Message[]`. */
  history?: unknown[];
  /** Restored rolling memory when resuming. */
  memory?: unknown;
  /** Per-turn tool loop cap. */
  maxSteps?: number;
  /**
   * Reset rolling-memory bookkeeping before this turn runs — "Build" (fresh context)
   * asks the model as if it were turn 1 of a new session. Unlike its siblings above,
   * this one rides `session/prompt`, not `session/new`: it applies to a specific turn
   * of an already-running session, not session construction.
   */
  resetContext?: boolean;
}

export function readOrchestraMeta(meta: unknown): OrchestraSessionMeta {
  if (!meta || typeof meta !== "object") return {};
  const value = (meta as Record<string, unknown>)[ORCHESTRA_META];
  return value && typeof value === "object" ? (value as OrchestraSessionMeta) : {};
}

export function writeOrchestraMeta(value: OrchestraSessionMeta): Record<string, unknown> {
  return { [ORCHESTRA_META]: value };
}

/**
 * What rides under `ORCHESTRA_META` on a `usage_update`: the token split ACP does not model, and
 * the composed-context figure the transcript's context indicator renders.
 */
export interface OrchestraUsageMeta {
  tokens?: AcpTokenUsage;
  recentIncludedCount?: number;
}

export function writeOrchestraUsage(value: OrchestraUsageMeta): Record<string, unknown> {
  return { [ORCHESTRA_META]: value };
}

export function readOrchestraUsage(meta: unknown): OrchestraUsageMeta {
  if (!meta || typeof meta !== "object") return {};
  const value = (meta as Record<string, unknown>)[ORCHESTRA_META];
  return value && typeof value === "object" ? (value as OrchestraUsageMeta) : {};
}

/** The config option id Orchestra uses for the model selector. */
export const MODEL_CONFIG_ID = "model" as const;

export interface AcpSessionConfigSelectOption {
  value: string;
  name: string;
  description?: string | null;
}

export interface AcpSessionConfigOption {
  id: string;
  name: string;
  description?: string | null;
  /** The `SessionConfigSelect` variant — the only one Orchestra produces or consumes. */
  currentValue?: string;
  options?: { options: AcpSessionConfigSelectOption[] } | AcpSessionConfigSelectOption[];
}

export interface AcpSetSessionConfigOptionRequest {
  sessionId: string;
  configId: string;
  value?: string;
}

export interface AcpSetSessionConfigOptionResponse {
  configOptions?: AcpSessionConfigOption[] | null;
}

/** Flatten either shape of `SessionConfigSelectOptions` (bare list or grouped). */
export function configSelectOptions(
  option: AcpSessionConfigOption | undefined,
): AcpSessionConfigSelectOption[] {
  if (!option?.options) return [];
  return Array.isArray(option.options) ? option.options : (option.options.options ?? []);
}

// ---------------------------------------------------------------- content

export interface AcpTextContent {
  type: "text";
  text: string;
}

/** Only `text` is produced or consumed; other variants pass through untouched. */
export type AcpContentBlock = AcpTextContent | { type: string; [key: string]: unknown };

export function acpText(text: string): AcpTextContent {
  return { type: "text", text };
}

export function contentBlockText(block: AcpContentBlock | undefined): string {
  if (!block) return "";
  return block.type === "text" && typeof (block as AcpTextContent).text === "string"
    ? (block as AcpTextContent).text
    : "";
}

// ---------------------------------------------------------------- initialize

export interface AcpInitializeRequest {
  protocolVersion: number;
  clientCapabilities?: Record<string, unknown>;
  clientInfo?: { name: string; version?: string };
}

export interface AcpInitializeResponse {
  protocolVersion: number;
  agentCapabilities?: {
    loadSession?: boolean;
    promptCapabilities?: { image?: boolean; audio?: boolean; embeddedContext?: boolean };
  };
  agentInfo?: { name: string; version?: string };
  authMethods?: unknown[];
}

// ---------------------------------------------------------------- sessions

export interface AcpNewSessionRequest {
  cwd: string;
  mcpServers: unknown[];
  additionalDirectories?: string[];
}

export interface AcpSessionMode {
  id: string;
  name: string;
  description?: string | null;
}

export interface AcpSessionModeState {
  currentModeId: string;
  availableModes: AcpSessionMode[];
}

export interface AcpNewSessionResponse {
  sessionId: string;
  modes?: AcpSessionModeState | null;
  configOptions?: AcpSessionConfigOption[] | null;
}

export interface AcpPromptRequest {
  sessionId: string;
  prompt: AcpContentBlock[];
}

/**
 * Why a turn stopped. `cancelled` MUST be returned when the client sent
 * `session/cancel`, even if the cancellation threw underneath — the agent catches and
 * answers, so the client can tell an abort from a crash.
 */
export type AcpStopReason =
  | "end_turn"
  | "max_tokens"
  | "max_turn_requests"
  | "refusal"
  | "cancelled";

export interface AcpPromptResponse {
  stopReason: AcpStopReason;
}

export interface AcpCancelNotification {
  sessionId: string;
}

export interface AcpSetSessionModeRequest {
  sessionId: string;
  modeId: string;
}

export interface AcpSetSessionModeResponse {
  modes?: AcpSessionModeState | null;
}

// ---------------------------------------------------------------- tool calls

export type AcpToolCallStatus = "pending" | "in_progress" | "completed" | "failed";

export type AcpToolKind =
  | "read"
  | "edit"
  | "delete"
  | "move"
  | "search"
  | "execute"
  | "think"
  | "fetch"
  | "switch_mode"
  | "other";

/** A tool call's output. Only the `content` variant is produced here. */
export type AcpToolCallContent =
  | { type: "content"; content: AcpContentBlock }
  | { type: string; [key: string]: unknown };

// ---------------------------------------------------------------- plan

export interface AcpCost {
  amount: number;
  currency: string;
}

/**
 * The input/output token split, carried under `ORCHESTRA_META` on a `usage_update`.
 *
 * ACP's `usage_update` models context (`used`/`size`) and money (`cost`), but **not** the token
 * breakdown — and `Jobs.InputTokens`/`OutputTokens`/`Cache*` are what the Processor accumulates
 * and prices from (`JobEventProcessor.TryAccumulateUsageAsync`). So the standard fields are always
 * sent, and the split rides alongside for agents that can supply it.
 *
 * An agent that sends only the standard fields is not broken: context usage renders, and the token
 * columns stay 0 for that session. That is a real limitation and is written down in ADR-20 rather
 * than hidden — it is the reason spend accounting for a third-party ACP agent is still open.
 */
export interface AcpTokenUsage {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
}

export interface AcpPlanEntry {
  content: string;
  priority: "high" | "medium" | "low";
  status: "pending" | "in_progress" | "completed";
}

// ---------------------------------------------------------------- updates

export type AcpSessionUpdate =
  | { sessionUpdate: "user_message_chunk"; content: AcpContentBlock; messageId?: string }
  | { sessionUpdate: "agent_message_chunk"; content: AcpContentBlock; messageId?: string }
  | { sessionUpdate: "agent_thought_chunk"; content: AcpContentBlock; messageId?: string }
  | {
      sessionUpdate: "tool_call";
      toolCallId: string;
      title: string;
      kind?: AcpToolKind;
      status?: AcpToolCallStatus;
      content?: AcpToolCallContent[];
      rawInput?: unknown;
      rawOutput?: unknown;
    }
  | {
      sessionUpdate: "tool_call_update";
      toolCallId: string;
      title?: string | null;
      kind?: AcpToolKind;
      status?: AcpToolCallStatus;
      content?: AcpToolCallContent[] | null;
      rawInput?: unknown;
      rawOutput?: unknown;
    }
  | { sessionUpdate: "plan"; entries: AcpPlanEntry[] }
  | { sessionUpdate: "current_mode_update"; currentModeId: string }
  | {
      sessionUpdate: "usage_update";
      /** Context tokens consumed. */
      used: number;
      /** Context window size. */
      size: number;
      cost?: AcpCost;
      /** Token split under ORCHESTRA_META — ACP models neither, see AcpTokenUsage. */
      _meta?: Record<string, unknown>;
    }
  | { sessionUpdate: string; [key: string]: unknown };

export interface AcpSessionNotification {
  sessionId: string;
  update: AcpSessionUpdate;
}

/**
 * Orchestra's mode ids over the wire.
 *
 * ACP's canonical ids are `code`/`architect`/`ask`; ours are `agent`/`plan`/`ask`
 * because those are what the UI has to say to a non-developer. The mapping lives at
 * the protocol boundary, in one direction each way, so nothing above it has to know
 * that two vocabularies exist. `orchestra-agent acp` advertises Orchestra's ids
 * directly; an external agent advertising ACP's canonical ids is matched by
 * `acpModeIdFor` falling back through the aliases.
 */
export const ACP_MODE_ALIASES: Record<string, string[]> = {
  agent: ["agent", "code", "build", "default"],
  plan: ["plan", "architect", "planning"],
  ask: ["ask", "chat", "question"],
};

/** Pick the id an agent actually advertises for one of our modes, if any. */
export function acpModeIdFor(mode: string, availableModes: AcpSessionMode[]): string | null {
  const aliases = ACP_MODE_ALIASES[mode] ?? [mode];
  for (const alias of aliases) {
    const hit = availableModes.find((m) => m.id.toLowerCase() === alias);
    if (hit) return hit.id;
  }
  return null;
}

/** Map an agent-reported mode id back to ours. Unknown ids map to null, not to a guess. */
export function orchestraModeFor(modeId: string): "agent" | "plan" | "ask" | null {
  const lowered = modeId.toLowerCase();
  for (const [mode, aliases] of Object.entries(ACP_MODE_ALIASES)) {
    if (aliases.includes(lowered)) return mode as "agent" | "plan" | "ask";
  }
  return null;
}
