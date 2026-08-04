import type { HarnessEvent } from "@orchestra/harness";

export type HarnessStatus = "idle" | "running" | "needs_human" | "stopped" | "error";

export interface TranscriptMessage {
  id: string;
  role: "user" | "assistant" | "tool" | "system" | "log";
  content: string;
  timestamp: number;
  /** Client that sent a user message ("web", "tui") — multi-client attribution. */
  origin?: string;
  model?: string;
  toolName?: string;
  toolArgs?: string;
  /**
   * The harness's tool-call id, kept so `tool_execution_update` / `_end` can find
   * the message that `tool_execution_start` created.
   *
   * `reduceHarnessEvent` reduces **one event per call**, so any correlation held
   * in a local variable is gone by the time the next event arrives. The assistant
   * path already works around this by re-finding its in-flight message from the
   * transcript; tool calls had no equivalent, so every tool rendered twice — once
   * from `start` with arguments and no result, once from `end` with a result and
   * no arguments. Persisting the id on the message is what lets the same
   * rebuild-from-state trick work for tools.
   */
  toolCallId?: string;
  isStreaming?: boolean;
  isError?: boolean;
  logLevel?: "info" | "error";
}

/** Rolling estimate from the latest context_compose event. */
export interface ContextUsage {
  estimatedTokens: number;
  contextWindow: number;
  recentIncludedCount: number;
}

export interface TranscriptState {
  messages: TranscriptMessage[];
  status: HarnessStatus;
  currentTurnId: number;
  model?: string;
  contextUsage?: ContextUsage;
}

export interface AgentSessionClient {
  readonly mode: "local" | "remote";
  readonly status: HarnessStatus;
  subscribe(handler: (event: HarnessEvent) => void): () => void;
  getTranscript(): TranscriptState;
  submitFollowUp(text: string): Promise<void>;
  abort(): Promise<void>;
  dispose(): void;
}

export interface LocalSessionOptions {
  cwd?: string;
  scratchDir?: string;
  prompt: string;
  model?: string;
  mode?: "interactive" | "autonomous";
  maxFollowUps?: number;
  jsonEvents?: boolean;
  /** Persist events + logs under ~/.orca/sessions/<id>/ (default: true). */
  persistSession?: boolean;
  /** Override sessions root (default ~/.orca/sessions). */
  sessionsRoot?: string;
  /** Resume into an existing persisted session directory id. */
  sessionId?: string;
  onEvent?: (event: HarnessEvent) => void;
}

export interface RemoteSessionOptions {
  apiUrl: string;
  /** Static token, or a resolver invoked per request (CLI auth cache / Azure credential). */
  token?: string | (() => Promise<string | undefined>);
  /**
   * Extra headers on every request, including the SSE stream.
   *
   * Exists for credential paths that are not bearer tokens. The local stack is the current one: the
   * API's Development-only header seam identifies the caller by `X-Local-Dev-Subject`, and without a
   * way to send it the web portal cannot attach to a session on a machine with no Entra tenant.
   *
   * Streaming uses `fetch`, not `EventSource`, which is what makes arbitrary headers possible here at
   * all — worth knowing before anyone "simplifies" the stream loop.
   *
   * Never overrides `Authorization`: a real token always wins, mirroring the server's selector.
   */
  headers?: Record<string, string> | (() => Promise<Record<string, string>>);
  /** Attach to an existing session instead of creating one (`--attach <id>`): replays the event log, then resumes SSE. */
  jobId?: string;
  repoUrl?: string;
  /** Feature branch the remote session works on (required when creating). */
  branch?: string;
  /** Initial prompt. When empty, the first submitFollowUp() creates the session. */
  prompt?: string;
  model?: string;
  title?: string;
  projectId?: string;
  credentialName?: string;
  /** Attribution tag sent with follow-ups ("web", "tui") — shown in multi-client transcripts. */
  origin?: string;
  onEvent?: (event: HarnessEvent) => void;
  /**
   * Every event record, before it is mapped to a transcript event — including the
   * ones that do not map at all.
   *
   * `onEvent` only ever sees records the reducer understands, which is the right
   * default for rendering a conversation but drops everything else on the floor.
   * Out-of-band traffic that shares the session's event stream (the file
   * explorer's `fs_result` replies and its per-turn `fs_changes` summaries) has
   * no transcript representation and would otherwise be invisible to the client.
   *
   * `rehydrating` distinguishes replayed history from live frames, so a consumer
   * can rebuild state from the log without mistaking the past for the present.
   */
  onRawEvent?: (record: Record<string, unknown>, meta: { rehydrating: boolean }) => void;
  /** Diagnostic trace (API calls, SSE lifecycle, phase changes). Callers persist it. */
  onDebug?: (line: string) => void;
  /** Injected for tests. */
  fetchImpl?: typeof fetch;
}
