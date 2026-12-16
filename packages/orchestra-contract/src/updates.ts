import { z } from "zod";
import { SessionPullRequest } from "./dispatch.ts";

/**
 * The kinds of an Inbox update (`GET /v1/updates`):
 * - `work_done`: a work item of one of the person's projects moved to done (`result`: the cause, for example `completed`
 *   or `recorded`).
 * - `work_comment`: a comment on a work item by another member of the person's project (`summary`: the comment text).
 * - `run_done`: a session that the person started for a work item ended and submitted the item for review.
 * - `run_failed`: a session that the person started for a work item failed (`result`: the Sand end code, or
 *   `start_failed`); Orchestra tries again when retries remain.
 * - `child_done`, `child_failed`: a child session of the person's lead thread ended (`summary`: its result summary).
 * A later server can add kinds: a client shows an unknown kind as a plain update.
 */
export const INBOX_UPDATE_KINDS = ["work_done", "work_comment", "run_done", "run_failed", "child_done", "child_failed"] as const;
export type InboxUpdateKind = typeof INBOX_UPDATE_KINDS[number];

export const InboxUpdate = z.object({
  /** Stable across reads: the kind and the record that the update comes from. */
  id: z.string(),
  kind: z.string(),
  projectId: z.string(),
  itemId: z.string(),
  /** The work item title, or for a child the child's title. */
  title: z.string(),
  /** The lead thread of a child update, else null. */
  threadId: z.string().nullable(),
  delegationId: z.string().nullable(),
  /** The Sand session of a run or a child, when known. */
  sessionId: z.string().nullable(),
  result: z.string().nullable(),
  summary: z.string().nullable(),
  at: z.string().datetime(),
  pullRequests: z.array(SessionPullRequest).default([]),
});
export type InboxUpdate = z.infer<typeof InboxUpdate>;

export const InboxUpdateList = z.object({ items: z.array(InboxUpdate) });
export type InboxUpdateList = z.infer<typeof InboxUpdateList>;

/** `GET /v1/updates?limit=`: the newest updates of the last 14 days, newest first (`limit` 1 to 200, default 50). */
export const InboxUpdateQuery = z.object({ limit: z.coerce.number().int().min(1).max(200).default(50) });
export type InboxUpdateQuery = z.infer<typeof InboxUpdateQuery>;

/** The time window of `GET /v1/updates`. */
export const INBOX_UPDATE_DAYS = 14;
