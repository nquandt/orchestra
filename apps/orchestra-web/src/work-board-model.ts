import type { DispatchState, WorkComment, WorkItem, WorkState, WorkSubmission } from "@orchestra/orchestra-contract";

const DONE_RECENT_MS = 7 * 24 * 60 * 60 * 1_000;

/** The visible dependency count, with the singular form for one item. */
export function dependencyCountText(count: number): string {
  return `${count} ${count === 1 ? "dependency" : "dependencies"}`;
}

export function workBoardColumns(showCancelled: boolean): WorkState[] {
  return showCancelled
    ? ["proposed", "ready", "in_work", "in_review", "done", "cancelled"]
    : ["proposed", "ready", "in_work", "in_review", "done"];
}

export function workItemsForColumn<T extends Pick<WorkItem, "state" | "updatedAt">>(
  items: readonly T[],
  state: WorkState,
  showOlderDone: boolean,
  now = Date.now(),
): T[] {
  const cutoff = now - DONE_RECENT_MS;
  return items.filter((item) => item.state === state
    && (state !== "done" || showOlderDone || Date.parse(item.updatedAt) >= cutoff));
}

export type WorkCardSessionTone = "info" | "warn" | "danger";
export interface WorkCardSessionChip { label: string; tone: WorkCardSessionTone }

/**
 * The session chip of a work card, or null. The column already says the state of the item, so a card shows a session
 * chip only for a live session (starting, running, waiting to retry) or one that needs the person (a question, a
 * failed session). An ended session (settled) shows no chip, also on Ready, Done and Cancelled cards.
 */
export function workCardSessionChip(input: {
  dispatchState: DispatchState | null | undefined;
  hasSession: boolean;
  waiting: boolean;
  sandSessionConfigured: boolean;
}): WorkCardSessionChip | null {
  const { dispatchState, hasSession, waiting, sandSessionConfigured } = input;
  if (!dispatchState || dispatchState === "settled") return null;
  if (waiting) return { label: "Waiting for you", tone: "warn" };
  if (dispatchState === "held") return { label: "Failed", tone: "danger" };
  if (!sandSessionConfigured && hasSession) return { label: "Cannot open", tone: "info" };
  if (dispatchState === "requested") return { label: "Starting", tone: "info" };
  if (dispatchState === "retry_wait") return { label: "Waiting to retry", tone: "info" };
  return { label: "Running", tone: "info" };
}

/**
 * The repository of a work card, or null: only a repository that the item names (the branch rule of its submission,
 * else the repository of its first pull request). The board never falls back to a repository of the project: an item
 * with no repository may be about any repository.
 */
export function workCardRepository(item: Pick<WorkItem, "submission">): string | null {
  const submission = item.submission;
  if (!submission) return null;
  return submission.branch?.repositories[0] ?? submission.pullRequests[0]?.repository ?? null;
}

/**
 * True when the dispatch of an item is an old session: it ended (settled), and the current submission of the item did
 * not come from it (no submission, a submission recorded outside Orchestra, or one from another session). The peek
 * shows such a session collapsed, below the submission.
 */
export function isOldSession(
  dispatch: { state: DispatchState; sessionId: string | null; runs: readonly { sessionId: string }[] },
  submission: Pick<WorkSubmission, "kind" | "ref"> | null | undefined,
): boolean {
  if (dispatch.state !== "settled") return false;
  if (!submission || submission.kind !== "report") return true;
  return submission.ref !== dispatch.sessionId && !dispatch.runs.some((run) => run.sessionId === submission.ref);
}

/**
 * The note of a recorded item, or null: the newest comment that `POST .../record` wrote. It is a comment by the person
 * who recorded the item (`author`: the `ref` of the external submission) with no session (`sessionId` empty); a comment
 * of an agent session always has its session ID.
 */
export function recordNote(comments: readonly Pick<WorkComment, "author" | "sessionId" | "text" | "createdAt">[] | null | undefined, recorderId: string): string | null {
  let note: { text: string; at: number } | null = null;
  for (const comment of comments ?? []) {
    if (comment.sessionId !== "" || comment.author !== recorderId) continue;
    const at = Date.parse(comment.createdAt);
    if (!note || at >= note.at) note = { text: comment.text, at };
  }
  return note?.text ?? null;
}
