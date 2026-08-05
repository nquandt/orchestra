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
  sessionUpdate: "session/update",
} as const;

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
