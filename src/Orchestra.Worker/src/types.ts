/**
 * Shared types for the Orchestra worker. The agent session/event shapes come
 * directly from @orchestra/agent; this file only holds worker-local types
 * (job commands, deliverable stats, turn outcome, handoff).
 */

export type { AgentSession, AgentEvent, Message as AssistantMessage, ModelInfo } from "@orchestra/agent";

export type LogLevel = "info" | "error";

/** A command received on the job-commands queue. */
export interface JobCommand {
  type: string;
  text?: string;
  /** Client attribution for follow-ups ("web", "tui") — surfaced in the transcript. */
  origin?: string;
  payload?: HitlPayload;
  id?: string;
  requestId?: string;
  cancelled?: boolean;
  confirmed?: boolean;
  value?: unknown;
  // add_repo (Phase W5)
  name?: string;
  url?: string;
  branch?: string;
  description?: string;
  // fs_list / fs_read / fs_diff (file explorer) — `path` is workspace-relative.
  path?: string;
  depth?: number;
  // set_mode — agent | plan | ask. Validated at the API and again here.
  mode?: string;
  // build_from_plan — raw PlanEntry[]-shaped payload, sanitized by normalizePlanEntries.
  entries?: unknown;
  fresh?: boolean;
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
  /** False when the worker exited due to hard timeout or other non-success drain. */
  success: boolean;
  /** e.g. "worker exit", "worker hard timeout" */
  exitReason: string;
}
