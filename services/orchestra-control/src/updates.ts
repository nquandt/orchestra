// The updates of the Inbox (`GET /v1/updates`): what happened in the person's projects, read from records that Orchestra
// already keeps. No table of its own: work transitions to done, the dispatch transitions of the runs that the person
// started, and the ended child sessions of the person's lead threads.
import { INBOX_UPDATE_DAYS, type InboxUpdate, type SessionPullRequest } from "@orchestra/orchestra-contract";
import type { Db } from "./db.ts";
import { pullRequestsBySession } from "./sand-pull-requests.ts";
import type { Caller } from "./store.ts";
import { submissionSelect, submissionViews, type SubmissionRow } from "./work.ts";

/** The longest child summary in an update; the thread has the whole text. */
const SUMMARY_LIMIT = 500;

function shortSummary(text: string | null): string | null {
  if (!text) return null;
  const trimmed = text.trim();
  return trimmed.length > SUMMARY_LIMIT ? `${trimmed.slice(0, SUMMARY_LIMIT - 1)}…` : trimmed || null;
}

/**
 * The newest updates of the last `INBOX_UPDATE_DAYS` days, newest first, at most `limit`:
 * - work items of the person's active projects that moved to done;
 * - the runs (dispatches) that the person started: a submit for review (`run_done`), a failed start or a failed try
 *   (`run_failed`). A held run is a Needs you card instead;
 * - the ended or failed children of the person's own lead threads.
 */
export async function listUpdates(db: Db, caller: Caller, limit: number, now: Date): Promise<InboxUpdate[]> {
  const since = new Date(now.getTime() - INBOX_UPDATE_DAYS * 24 * 60 * 60 * 1000).toISOString();
  return db.tx(async (tx) => {
    const done = await tx.all<{ id: string; at: string; cause: string; project_id: string; item_id: string; title: string }>(
      `SELECT t.id, t.at, t.cause, w.project_id, w.id AS item_id, w.title
       FROM work_transitions t JOIN work_items w ON w.id = t.item_id
       JOIN projects p ON p.id = w.project_id
       JOIN project_members m ON m.project_id = w.project_id AND m.user_id = ?
       WHERE p.tenant_id = ? AND p.state = 'active' AND t."to" = 'done' AND t.at >= ?
       ORDER BY t.at DESC, t.id DESC LIMIT ?`, caller.id, caller.tenant, since, limit,
    );
    const comments = await tx.all<{ id: string; at: string; project_id: string; item_id: string; title: string; text: string }>(
      `SELECT c.id, c.created_at AS at, c.project_id, c.item_id, w.title, c.text
       FROM person_work_comments c JOIN work_items w ON w.id = c.item_id
       JOIN projects p ON p.id = c.project_id
       JOIN project_members m ON m.project_id = c.project_id AND m.user_id = ?
       WHERE p.tenant_id = ? AND p.state = 'active' AND c.user_id <> ? AND c.created_at >= ?
       ORDER BY c.created_at DESC, c.id DESC LIMIT ?`, caller.id, caller.tenant, caller.id, since, limit,
    );
    const runs = await tx.all<{
      id: string; at: string; to: string; cause: string; dispatch_id: string; project_id: string; item_id: string; title: string;
      session_id: string | null;
    }>(
      `SELECT t.id, t.at, t."to" AS "to", t.cause, d.id AS dispatch_id, d.project_id, d.item_id, w.title,
         (SELECT r.session_id FROM dispatch_runs r WHERE r.dispatch_id = d.id AND r.started_at <= t.at
          ORDER BY r.try_number DESC LIMIT 1) AS session_id
       FROM dispatch_transitions t JOIN dispatches d ON d.id = t.dispatch_id
       JOIN work_items w ON w.id = d.item_id
       JOIN projects p ON p.id = d.project_id
       JOIN project_members m ON m.project_id = d.project_id AND m.user_id = d.requested_by
       WHERE p.tenant_id = ? AND p.state = 'active' AND d.requested_by = ? AND t.at >= ?
         AND ((t."to" = 'settled' AND t.cause IN ('submitted', 'start_failed')) OR t."to" = 'retry_wait')
       ORDER BY t.at DESC, t.id DESC LIMIT ?`, caller.tenant, caller.id, since, limit,
    );
    const children = await tx.all<{
      id: string; title: string; work_item_id: string; state: string; result_state: string | null; result_summary: string | null;
      ended_at: string; child_session_id: string | null; thread_id: string; project_id: string;
    }>(
      `SELECT d.id, d.title, d.work_item_id, d.state, d.result_state, d.result_summary, d.ended_at, d.child_session_id,
         t.id AS thread_id, t.project_id
       FROM lead_delegations d JOIN lead_threads t ON t.id = d.thread_id
       JOIN leads l ON l.id = t.lead_id JOIN projects p ON p.id = t.project_id
       JOIN project_members m ON m.project_id = t.project_id AND m.user_id = l.owner_user_id
       WHERE p.tenant_id = ? AND p.state = 'active' AND l.owner_kind = 'person' AND l.owner_user_id = ?
         AND d.state IN ('ended', 'failed') AND d.ended_at IS NOT NULL AND d.ended_at >= ?
       ORDER BY d.ended_at DESC, d.id DESC LIMIT ?`, caller.tenant, caller.id, since, limit,
    );

    const doneItems = [...new Set(done.map((row) => row.item_id))];
    const submissions = doneItems.length === 0 ? new Map() : await submissionViews(tx, await tx.all<SubmissionRow>(
      `${submissionSelect} WHERE s.item_id IN (${doneItems.map(() => "?").join(", ")})`, ...doneItems,
    ));
    const sessions = [...runs.map((row) => row.session_id), ...children.map((row) => row.child_session_id)]
      .filter((id): id is string => id !== null);
    const bySession = await pullRequestsBySession(tx, sessions);
    const pullRequestsOf = (sessionId: string | null): SessionPullRequest[] => sessionId ? bySession.get(sessionId) ?? [] : [];

    const updates: InboxUpdate[] = [
      ...comments.map((row): InboxUpdate => ({
        id: `work_comment:${row.id}`, kind: "work_comment", projectId: row.project_id, itemId: row.item_id, title: row.title,
        threadId: null, delegationId: null, sessionId: null, result: null, summary: shortSummary(row.text), at: row.at,
        pullRequests: [],
      })),
      ...done.map((row): InboxUpdate => ({
        id: `work_done:${row.id}`, kind: "work_done", projectId: row.project_id, itemId: row.item_id, title: row.title,
        threadId: null, delegationId: null, sessionId: null, result: row.cause, summary: null, at: row.at,
        pullRequests: submissions.get(row.item_id)?.pullRequests ?? [],
      })),
      ...runs.map((row): InboxUpdate => {
        const ok = row.to === "settled" && row.cause === "submitted";
        return {
          id: `${ok ? "run_done" : "run_failed"}:${row.id}`, kind: ok ? "run_done" : "run_failed", projectId: row.project_id,
          itemId: row.item_id, title: row.title, threadId: null, delegationId: null, sessionId: row.session_id,
          result: ok ? null : row.cause, summary: null, at: row.at, pullRequests: pullRequestsOf(row.session_id),
        };
      }),
      ...children.map((row): InboxUpdate => {
        const ok = row.state === "ended";
        return {
          id: `${ok ? "child_done" : "child_failed"}:${row.id}`, kind: ok ? "child_done" : "child_failed", projectId: row.project_id,
          itemId: row.work_item_id, title: row.title, threadId: row.thread_id, delegationId: row.id, sessionId: row.child_session_id,
          result: ok ? null : row.result_state, summary: shortSummary(row.result_summary), at: row.ended_at,
          pullRequests: pullRequestsOf(row.child_session_id),
        };
      }),
    ];
    return updates.sort((a, b) => b.at.localeCompare(a.at) || b.id.localeCompare(a.id)).slice(0, limit);
  });
}
