// What the Work page of a project shows: the tracking mode of the project (project settings, the same for each member)
// and the person's preferences (list or board, group by, cancelled and older done items).
import type { Preferences, Project, TrackingMode, WorkItem, WorkState } from "@orchestra/orchestra-contract";
import { workBoardColumns, workItemsForColumn } from "./work-board-model.ts";

/** The tracking mode of a project. An older server sends none: then the project has the states and the board. */
export function trackingModeOf(project: Pick<Project, "trackingMode"> | { trackingMode?: TrackingMode | null }): TrackingMode {
  const mode = project.trackingMode;
  return mode === "threads" || mode === "simple" || mode === "workflow" ? mode : "workflow";
}

/** True when the project has work items (not threads only): the Work page shows in the sidebar and the tabs. */
export const hasWork = (project: Pick<Project, "trackingMode"> | { trackingMode?: TrackingMode | null }): boolean =>
  trackingModeOf(project) !== "threads";

/**
 * The layout of the Work page. threads: a short note, no items. simple: one open and closed list. list: the work states
 * as groups of one list. board: the work states as columns.
 */
export type WorkLayout = "threads" | "simple" | "list" | "board";

export function workLayout(mode: TrackingMode, preferences: Pick<Preferences, "workView">): WorkLayout {
  if (mode === "threads") return "threads";
  if (mode === "simple") return "simple";
  return preferences.workView === "board" ? "board" : "list";
}

/** Simple issues: a done or cancelled item is closed; every other state is open. The states stay as they are. */
export const isClosed = (state: WorkState): boolean => state === "done" || state === "cancelled";

/** One group of a list. `state` is set when the group is one work state (then it can take a new item). */
export interface WorkGroup<T> {
  key: string;
  label: string;
  state?: WorkState;
  items: T[];
}

type ListItem = Pick<WorkItem, "state" | "updatedAt" | "priority" | "createdAt">;

const byPriorityThenNewest = <T extends ListItem>(a: T, b: T) => b.priority - a.priority || b.updatedAt.localeCompare(a.updatedAt);

/** The items that the list or the board shows: cancelled only with showCancelled; done older than 7 days only with showOlderDone. */
export function visibleWorkItems<T extends ListItem>(
  items: readonly T[],
  preferences: Pick<Preferences, "showCancelled" | "showOlderDone">,
  now = Date.now(),
): T[] {
  const states = new Set(workBoardColumns(preferences.showCancelled));
  const done = new Set(workItemsForColumn(items, "done", preferences.showOlderDone, now));
  return items.filter((item) => states.has(item.state) && (item.state !== "done" || done.has(item)));
}

/**
 * The groups of the Work list of a workflow project. status: one group for each state, in board order (empty groups too,
 * so a new item can go to Proposed or Ready). priority: one group for each priority, highest first. none: one group.
 */
export function workListGroups<T extends ListItem>(
  items: readonly T[],
  preferences: Pick<Preferences, "groupBy" | "showCancelled" | "showOlderDone">,
  labels: Record<WorkState, string>,
  now = Date.now(),
): WorkGroup<T>[] {
  if (preferences.groupBy === "status") {
    return workBoardColumns(preferences.showCancelled).map((state) => ({
      key: state,
      label: labels[state],
      state,
      items: workItemsForColumn(items, state, preferences.showOlderDone, now).sort(byPriorityThenNewest),
    }));
  }
  const visible = visibleWorkItems(items, preferences, now).sort(byPriorityThenNewest);
  if (preferences.groupBy === "none") return [{ key: "all", label: "All items", items: visible }];
  const priorities = [...new Set(visible.map((item) => item.priority))].sort((a, b) => b - a);
  return priorities.map((priority) => ({
    key: `priority:${priority}`,
    label: priority === 0 ? "No priority" : `Priority ${priority}`,
    items: visible.filter((item) => item.priority === priority),
  }));
}

/**
 * Simple issues: Open (newest first) and Closed (done, and cancelled with showCancelled; done older than 7 days only with
 * showOlderDone; last closed first).
 */
export function simpleIssueGroups<T extends ListItem>(
  items: readonly T[],
  preferences: Pick<Preferences, "showCancelled" | "showOlderDone">,
  now = Date.now(),
): WorkGroup<T>[] {
  const visible = visibleWorkItems(items, preferences, now);
  return [
    { key: "open", label: "Open", items: visible.filter((item) => !isClosed(item.state)).sort((a, b) => b.createdAt.localeCompare(a.createdAt)) },
    { key: "closed", label: "Closed", items: visible.filter((item) => isClosed(item.state)).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)) },
  ];
}
