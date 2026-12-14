/**
 * The pull requests that the Sand sessions of Orchestra opened (Sand: the release after 0.35.0; Sand docs/git.md, "The
 * pull requests of a session"). Sand records a pull request from the answer of the Git host to a create tool call
 * through its relay, never from the text of the agent. Orchestra reads them from two places:
 * - the event feed with `include=pull_requests`: the row `pull_request.opened`, once for each session, repository and
 *   number;
 * - `pullRequests` of `GET /v1/sessions/<id>`, when the dispatch polls the session (it also gives later changes of
 *   `head`, `base` and `draft`).
 *
 * One row for each session, repository and number (table `session_pull_requests`). A value that Sand does not give
 * (null) does not replace a known value. The address must be `https:` (`sandPullRequest`), else Orchestra keeps nothing.
 * Sand 0.35.0 and older give neither: then no row exists, and the web app links to a search by the branch rule.
 */
import type { SessionPullRequest } from "@orchestra/orchestra-contract";
import type { Tx } from "./db.ts";
import { sandPullRequest, type SandPullRequest, type ServiceEvent } from "./sand.ts";
import { refOf, type RequestRefKind } from "./sand-requests.ts";

/** The most rows for one session (as Sand: `MAX_SESSION_PULL_REQUESTS`). */
export const MAX_SESSION_PULL_REQUESTS = 100;

interface PullRequestRow {
  session_id: string;
  repository: string;
  number: number | string;
  url: string;
  head: string | null;
  base: string | null;
  draft: number | string | boolean | null;
}

export function isPullRequestEvent(event: ServiceEvent): boolean {
  return event.type === "pull_request.opened";
}

/** Keep the pull requests of one session (idempotent). `ref`: the Orchestra record of the session, or null. */
export async function savePullRequests(
  tx: Tx, sessionId: string, ref: { kind: RequestRefKind; id: string } | null, pullRequests: readonly SandPullRequest[], at: string,
): Promise<void> {
  for (const pullRequest of pullRequests) {
    const known = await tx.get("SELECT 1 AS found FROM session_pull_requests WHERE session_id = ? AND repository = ? AND number = ?",
      sessionId, pullRequest.repository, pullRequest.number);
    if (!known) {
      const count = await tx.get<{ n: number | string }>("SELECT COUNT(*) AS n FROM session_pull_requests WHERE session_id = ?", sessionId);
      if (Number(count?.n ?? 0) >= MAX_SESSION_PULL_REQUESTS) continue;
    }
    const draft = pullRequest.draft === null ? null : pullRequest.draft ? 1 : 0;
    await tx.run(
      `INSERT INTO session_pull_requests
         (session_id, repository, number, host, url, head, base, draft, ref_kind, ref_id, opened_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (session_id, repository, number) DO UPDATE SET
         url = excluded.url,
         head = COALESCE(excluded.head, session_pull_requests.head),
         base = COALESCE(excluded.base, session_pull_requests.base),
         draft = COALESCE(excluded.draft, session_pull_requests.draft),
         updated_at = excluded.updated_at`,
      sessionId, pullRequest.repository, pullRequest.number, pullRequest.host, pullRequest.url,
      pullRequest.head, pullRequest.base, draft, ref?.kind ?? null, ref?.id ?? null, pullRequest.createdAt ?? at, at,
    );
  }
}

/**
 * Apply one `pull_request.opened` row of the feed. Only the sessions of Orchestra (an `orchestra.*` label) count. A row
 * with no valid pull request (a field missing, an address that is not `https:`) changes nothing.
 */
export async function applyPullRequestEvent(tx: Tx, event: ServiceEvent): Promise<void> {
  const ref = refOf(event);
  if (!ref) return;
  const pullRequest = sandPullRequest(event.pullRequest);
  if (!pullRequest) return;
  await savePullRequests(tx, event.sessionId, ref, [{ ...pullRequest, createdAt: event.at }], event.at);
}

function view(row: PullRequestRow): SessionPullRequest {
  const draft = row.draft === null ? null : Number(row.draft) === 1 || row.draft === true;
  return { url: row.url, repository: row.repository, number: Number(row.number), head: row.head, base: row.base, draft };
}

/** The pull requests of the sessions, oldest first, by session. A session with none is not in the map. */
export async function pullRequestsBySession(tx: Tx, sessionIds: readonly string[]): Promise<Map<string, SessionPullRequest[]>> {
  const result = new Map<string, SessionPullRequest[]>();
  const unique = [...new Set(sessionIds)];
  for (let start = 0; start < unique.length; start += 200) {
    const chunk = unique.slice(start, start + 200);
    const rows = await tx.all<PullRequestRow>(
      `SELECT session_id, repository, number, url, head, base, draft FROM session_pull_requests
       WHERE session_id IN (${chunk.map(() => "?").join(", ")}) ORDER BY opened_at, repository, number`,
      ...chunk,
    );
    for (const row of rows) {
      const list = result.get(row.session_id) ?? [];
      list.push(view(row));
      result.set(row.session_id, list);
    }
  }
  return result;
}

/** The pull requests of the sessions, oldest first, in one list. */
export async function pullRequestsOf(tx: Tx, sessionIds: readonly string[]): Promise<SessionPullRequest[]> {
  const bySession = await pullRequestsBySession(tx, sessionIds);
  return sessionIds.filter((id, index) => sessionIds.indexOf(id) === index).flatMap((id) => bySession.get(id) ?? []);
}
