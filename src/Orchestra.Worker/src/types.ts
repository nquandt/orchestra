/**
 * Shared types for the Orchestra worker.
 *
 * The pi SDK (@earendil-works/pi-coding-agent) ships loose/partial types, so we
 * model only the event shapes and session surface the worker actually consumes.
 * Fields are intentionally permissive (optional / unknown) to tolerate SDK drift.
 */

export type LogLevel = "info" | "error";

/** A pi assistant message (role + content blocks or a plain string). */
export interface AssistantMessage {
  role?: string;
  model?: string;
  content?: string | Array<{ type?: string; text?: string }>;
}

/** Subset of the pi session API used by the worker. */
export interface PiSession {
  isStreaming?: boolean;
  prompt(text: string): Promise<unknown>;
  steer(text: string): Promise<unknown>;
  abort(): Promise<unknown>;
  setModel(model: unknown): Promise<unknown>;
  subscribe(handler: (event: PiEvent) => void | Promise<void>): unknown;
  respondExtensionUi?(response: unknown): Promise<unknown>;
  extensionUi?: { respond?(response: unknown): Promise<unknown> };
  send?(response: unknown): Promise<unknown>;
}

/** A pi session event delivered to the subscribe() handler. */
export interface PiEvent {
  type?: string;
  // message_update
  assistantMessageEvent?: {
    type?: string;
    delta?: string;
    partial?: { model?: string };
  };
  message?: AssistantMessage;
  // tool_execution_*
  toolCallId?: string;
  toolName?: string;
  tool?: { name?: string; input?: Record<string, unknown> };
  name?: string;
  args?: Record<string, unknown>;
  partialResult?: unknown;
  output?: unknown;
  data?: unknown;
  result?: unknown;
  isError?: boolean;
  // extension_ui_request
  id?: string;
  method?: string;
  title?: string;
  options?: unknown;
  request?: { type?: string; message?: string; title?: string };
  // agent_end
  messages?: AssistantMessage[];
  error?: unknown;
  errorMessage?: string;
}

/** A model descriptor from the pi ModelRegistry. */
export interface ModelInfo {
  provider: string;
  id: string;
}

/** A command received on the job-commands queue. */
export interface JobCommand {
  type: string;
  text?: string;
  payload?: HitlPayload;
  id?: string;
  requestId?: string;
  cancelled?: boolean;
  confirmed?: boolean;
  value?: unknown;
}

export interface HitlPayload {
  type?: string;
  id?: string;
  requestId?: string;
  cancelled?: boolean;
  confirmed?: boolean;
  value?: unknown;
}

/** Aggregated per-session deliverable counters. */
export interface SessionStats {
  orcaTaskCreates: number;
  orcaRuns: number;
  filesWritten: number;
  scratchFilesWritten: number;
  turnCount: number;
}

export interface TurnOutcome {
  needsHuman: boolean;
  reason: string | null;
  source: "hitl" | "token" | "none";
}

export interface PrDraft {
  title: string | null;
  body: string;
  raw: string;
}

export interface HandoffObject {
  jobId: string;
  workBranch: string;
  commitSha: string | null;
  commitsAheadOfTrunk: number | null;
  hasMergeableChanges: boolean;
  summary: string;
  prTitle: string | null;
  prDescription: string | null;
  diffStat: string | null;
  commitLog: string | null;
}
