/**
 * The open requests of the agents (Sand 0.33.0 or later). The Sand event feed with `include=requests` gives the rows
 * `request.opened`, `request.answered`, `request.canceled`, `request.escalated` (with `requestId` and `requestKind`,
 * never the text) and `session.parked`. Orchestra keeps one row for each open request of its sessions, so the item page,
 * the lead thread page and the Needs you list can say "Waiting for your answer". The person answers in Sand.
 *
 * The answer or the cancel of a request deletes its row. The end of the prompt, the end of the session (`session.ended`,
 * `session.deleted`, a failed `session.stopped`, `sandbox.lost`) deletes all the rows of the session: Sand cancels the
 * open requests at the end of a turn. The reads also check the state of the dispatch, the thread or the delegation.
 */
import type { OpenSandRequest } from "@orchestra/orchestra-contract";
import type { Statement, Tx } from "./db.ts";
import type { ServiceEvent } from "./sand.ts";

export type RequestRefKind = "dispatch" | "thread" | "delegation";

const REQUEST_EVENTS: Record<string, true> = {
  "request.opened": true, "request.answered": true, "request.canceled": true, "request.escalated": true, "session.parked": true,
};
const SESSION_END_EVENTS: Record<string, true> = {
  "prompt.done": true, "prompt.failed": true, "prompt.interrupted": true, "prompt.canceled": true,
  "session.ended": true, "session.deleted": true, "sandbox.lost": true,
};

export interface RequestRow {
  session_id: string;
  request_id: string;
  kind: string;
  ref_kind: RequestRefKind;
  ref_id: string;
  opened_at: string;
  escalated_at: string | null;
  parked_at: string | null;
}

export function isRequestEvent(event: ServiceEvent): boolean {
  return Object.hasOwn(REQUEST_EVENTS, event.type);
}

/** The Orchestra record of a session, from its labels: the delegation, the thread, or the dispatch. */
export function refOf(event: ServiceEvent): { kind: RequestRefKind; id: string } | null {
  const labels = event.labels ?? {};
  if (labels["orchestra.delegation"]) return { kind: "delegation", id: labels["orchestra.delegation"] };
  if (labels["orchestra.thread"]) return { kind: "thread", id: labels["orchestra.thread"] };
  if (labels["orchestra.dispatch"]) return { kind: "dispatch", id: labels["orchestra.dispatch"] };
  return null;
}

/** Apply one request row of the feed (idempotent on replay). Rows of other sessions change nothing. */
export async function applyRequestEvent(tx: Tx, event: ServiceEvent): Promise<void> {
  const ref = refOf(event);
  if (!ref) return;
  if (event.type === "session.parked") {
    await tx.run("UPDATE sand_requests SET parked_at = COALESCE(parked_at, ?) WHERE session_id = ?", event.at, event.sessionId);
    return;
  }
  const requestId = typeof event.requestId === "string" ? event.requestId : "";
  if (!requestId) return;
  if (event.type === "request.opened") {
    const kind = typeof event.requestKind === "string" && event.requestKind ? event.requestKind.slice(0, 40) : "question";
    await tx.run(
      `INSERT INTO sand_requests (session_id, request_id, kind, ref_kind, ref_id, opened_at, escalated_at, parked_at)
       VALUES (?, ?, ?, ?, ?, ?, NULL, NULL) ON CONFLICT (session_id, request_id) DO NOTHING`,
      event.sessionId, requestId, kind, ref.kind, ref.id, event.at,
    );
  } else if (event.type === "request.escalated") {
    await tx.run(
      "UPDATE sand_requests SET escalated_at = COALESCE(escalated_at, ?) WHERE session_id = ? AND request_id = ?",
      event.at, event.sessionId, requestId,
    );
  } else {
    await tx.run("DELETE FROM sand_requests WHERE session_id = ? AND request_id = ?", event.sessionId, requestId);
  }
}

/** A prompt end or a session end closes all the open requests of the session. */
/** The statement that deletes the open requests of a session at the end of its prompt or session, or null. */
export function clearRequestsForEvent(event: ServiceEvent): Statement | null {
  const failedStop = event.type === "session.stopped" && event.status === "failed";
  if (!failedStop && !Object.hasOwn(SESSION_END_EVENTS, event.type)) return null;
  return { sql: "DELETE FROM sand_requests WHERE session_id = ?", params: [event.sessionId] };
}

export function requestView(row: RequestRow): OpenSandRequest {
  return {
    requestId: row.request_id,
    kind: row.kind,
    openedAt: row.opened_at,
    escalated: row.escalated_at !== null,
    parked: row.parked_at !== null,
  };
}

/** The open requests of one record and session, oldest first. */
export async function openRequests(tx: Tx, kind: RequestRefKind, refId: string, sessionId: string | null): Promise<OpenSandRequest[]> {
  if (!sessionId) return [];
  const rows = await tx.all<RequestRow>(
    "SELECT * FROM sand_requests WHERE ref_kind = ? AND ref_id = ? AND session_id = ? ORDER BY opened_at, request_id",
    kind, refId, sessionId,
  );
  return rows.map(requestView);
}
