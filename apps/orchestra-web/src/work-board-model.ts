import type { WorkItem, WorkState } from "@orchestra/orchestra-contract";

const DONE_RECENT_MS = 7 * 24 * 60 * 60 * 1_000;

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
