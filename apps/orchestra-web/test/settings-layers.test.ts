// The two settings layers without a browser: the tracking mode of a project, the person's preferences (resolve, apply a
// change, save with rollback), the Work page layouts, and the move of the old board options. Deterministic: no timers.
import { expect, test } from "bun:test";
import { MutationObserver, QueryClient } from "@tanstack/react-query";
import {
  PREFERENCE_DEFAULTS,
  preferenceSource,
  Project,
  resolvePreferences,
  SetPreferencesBody,
  validPreferences,
  type PreferenceDocument,
  type WorkItem,
} from "@orchestra/orchestra-contract";
import { keys, PERSISTED_RESOURCES } from "../src/query-keys.ts";
import { applyPreferenceChange, inboxNotifyChoice, preferenceText } from "../src/preferences-model.ts";
import { savePreferencesMutation } from "../src/use-preferences.ts";
import { PROJECT_TABS, projectTabsFor, WORK_STATE_LABELS } from "../src/project-tabs.tsx";
import { dropLegacyWorkBoardPreferences, legacyValuesToMove, readLegacyWorkBoardPreferences } from "../src/work-board-preferences.ts";
import { hasWork, isClosed, simpleIssueGroups, trackingModeOf, visibleWorkItems, workLayout, workListGroups } from "../src/work-view-model.ts";

const now = Date.parse("2026-12-15T12:00:00.000Z");
const item = (id: string, state: WorkItem["state"], updatedAt: string, priority = 0, createdAt = updatedAt) => ({ id, state, updatedAt, createdAt, priority });
const items = [
  item("proposed", "proposed", "2026-12-15T11:00:00.000Z"),
  item("ready-high", "ready", "2026-12-14T11:00:00.000Z", 2),
  item("in-work", "in_work", "2026-12-15T10:00:00.000Z", 1),
  item("review", "in_review", "2026-12-15T09:00:00.000Z"),
  item("done-recent", "done", "2026-12-10T12:00:00.000Z"),
  item("done-old", "done", "2026-12-01T12:00:00.000Z"),
  item("cancelled", "cancelled", "2026-12-15T08:00:00.000Z"),
];
const ids = (list: readonly { id: string }[]) => list.map(({ id }) => id);

test("an older server sends no tracking mode: the project reads as workflow and keeps its Work page", () => {
  const old = Project.parse({
    id: "p1", name: "Shop", kind: "project", state: "active", version: 1, ownerId: "owner",
    createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z", archivedAt: null, role: "owner",
  });
  expect(old.trackingMode).toBe("workflow");
  expect(trackingModeOf({})).toBe("workflow");
  expect(trackingModeOf({ trackingMode: "simple" })).toBe("simple");
  expect(hasWork({ trackingMode: "threads" })).toBe(false);
  expect(projectTabsFor({}).map(({ id }) => id)).toEqual(PROJECT_TABS.map(({ id }) => id));
  expect(projectTabsFor({ trackingMode: "threads" }).map(({ id }) => id)).toEqual(["overview", "threads", "settings"]);
  expect(projectTabsFor({ trackingMode: "simple" }).map(({ id }) => id)).toContain("work");
});

test("the layout follows the tracking mode first, then the person's work view", () => {
  expect(workLayout("threads", { workView: "board" })).toBe("threads");
  expect(workLayout("simple", { workView: "board" })).toBe("simple");
  expect(workLayout("workflow", { workView: "board" })).toBe("board");
  expect(workLayout("workflow", { workView: "list" })).toBe("list");
});

test("simple issues: done and cancelled are closed, every other state is open; the states stay", () => {
  expect(["proposed", "ready", "in_work", "in_review"].map((state) => isClosed(state as WorkItem["state"]))).toEqual([false, false, false, false]);
  expect(isClosed("done")).toBe(true);
  expect(isClosed("cancelled")).toBe(true);
  const groups = simpleIssueGroups(items, { showCancelled: false, showOlderDone: false }, now);
  expect(groups.map(({ label }) => label)).toEqual(["Open", "Closed"]);
  // Open: newest first. Closed: the recent done only (no cancelled, no older done).
  expect(ids(groups[0]!.items)).toEqual(["proposed", "in-work", "review", "ready-high"]);
  expect(ids(groups[1]!.items)).toEqual(["done-recent"]);
  const all = simpleIssueGroups(items, { showCancelled: true, showOlderDone: true }, now);
  expect(ids(all[1]!.items)).toEqual(["cancelled", "done-recent", "done-old"]);
  expect(all[1]!.items.find(({ id }) => id === "cancelled")?.state).toBe("cancelled");
});

test("the workflow list groups by status, by priority or not at all, with the same hidden items as the board", () => {
  const options = { showCancelled: false, showOlderDone: false };
  expect(ids(visibleWorkItems(items, options, now))).toEqual(["proposed", "ready-high", "in-work", "review", "done-recent"]);
  const byStatus = workListGroups(items, { ...options, groupBy: "status" }, WORK_STATE_LABELS, now);
  expect(byStatus.map(({ label, items: inGroup }) => [label, ids(inGroup)])).toEqual([
    ["Proposed", ["proposed"]], ["Ready", ["ready-high"]], ["In progress", ["in-work"]], ["In review", ["review"]], ["Done", ["done-recent"]],
  ]);
  expect(byStatus.map(({ state }) => state)).toEqual(["proposed", "ready", "in_work", "in_review", "done"]);
  const byPriority = workListGroups(items, { showCancelled: true, showOlderDone: false, groupBy: "priority" }, WORK_STATE_LABELS, now);
  expect(byPriority.map(({ label, items: inGroup }) => [label, ids(inGroup)])).toEqual([
    ["Priority 2", ["ready-high"]], ["Priority 1", ["in-work"]], ["No priority", ["proposed", "review", "cancelled", "done-recent"]],
  ]);
  expect(byPriority.every(({ state }) => state === undefined)).toBe(true);
  const none = workListGroups(items, { ...options, groupBy: "none" }, WORK_STATE_LABELS, now);
  expect(none).toHaveLength(1);
  expect(ids(none[0]!.items)).toEqual(["ready-high", "in-work", "proposed", "review", "done-recent"]);
});

test("a preference resolves to the project value, else the person's default, else the built-in value", () => {
  const document: PreferenceDocument = { defaults: { workView: "board", density: "compact" }, projects: { p1: { workView: "list" } } };
  expect(resolvePreferences(null)).toEqual(PREFERENCE_DEFAULTS);
  expect(resolvePreferences(document)).toMatchObject({ workView: "board", density: "compact", groupBy: "status" });
  expect(resolvePreferences(document, "p1")).toMatchObject({ workView: "list", density: "compact", startPage: "new-thread" });
  expect(resolvePreferences(document, "p2").workView).toBe("board");
  expect(preferenceSource(document, "workView", "p1")).toBe("project");
  expect(preferenceSource(document, "density", "p1")).toBe("default");
  expect(preferenceSource(document, "startPage", "p1")).toBe("built-in");
  // A value that is not valid (an older or a newer app wrote it) does not apply.
  expect(validPreferences({ workView: "grid", density: "compact", other: 1, inboxNotify: ["questions", "questions"] })).toEqual({ density: "compact" });
  expect(resolvePreferences({ defaults: { workView: "grid" } as never, projects: {} }).workView).toBe("list");
});

test("a change body: null clears a value, an unknown key or value is refused", () => {
  expect(SetPreferencesBody.safeParse({ values: { workView: "board" } }).success).toBe(true);
  expect(SetPreferencesBody.safeParse({ projectId: "p1", values: { workView: null } }).success).toBe(true);
  expect(SetPreferencesBody.safeParse({ values: { workView: "grid" } }).success).toBe(false);
  expect(SetPreferencesBody.safeParse({ values: { colour: "red" } }).success).toBe(false);
  expect(SetPreferencesBody.safeParse({ values: { inboxNotify: ["questions", "failed-runs"] } }).success).toBe(true);
});

test("a change applies to the cached document as the server applies it", () => {
  const start: PreferenceDocument = { defaults: { workView: "board" }, projects: { p1: { density: "compact" } } };
  expect(applyPreferenceChange(start, { values: { workView: null, groupBy: "none" } })).toEqual({ defaults: { groupBy: "none" }, projects: { p1: { density: "compact" } } });
  expect(applyPreferenceChange(start, { projectId: "p1", values: { density: null } })).toEqual({ defaults: { workView: "board" }, projects: {} });
  expect(applyPreferenceChange(start, { projectId: "p2", values: { startPage: "overview" } }).projects).toEqual({ p1: { density: "compact" }, p2: { startPage: "overview" } });
  expect(start).toEqual({ defaults: { workView: "board" }, projects: { p1: { density: "compact" } } });
});

test("the words of the table", () => {
  expect(preferenceText("workView", "board")).toBe("Board");
  expect(preferenceText("startPage", "new-thread")).toBe("New thread");
  expect(preferenceText("inboxNotify", ["questions", "approvals", "reviews"])).toBe("Questions, approvals, reviews");
  expect(inboxNotifyChoice(["reviews", "questions", "approvals", "failed-runs"])).toBe("failed");
  expect(inboxNotifyChoice(["questions"])).toBeNull();
});

test("the preferences are kept in the persisted cache, and a refused save goes back", async () => {
  expect(keys.preferences()).toEqual(["preferences"]);
  expect(PERSISTED_RESOURCES.has(keys.preferences()[0])).toBe(true);
  const qc = new QueryClient();
  const before: PreferenceDocument = { defaults: { workView: "list" }, projects: {} };
  qc.setQueryData(keys.preferences(), before);
  let answer: PromiseWithResolvers<PreferenceDocument> | undefined;
  const api = { setPreferences: () => (answer = Promise.withResolvers<PreferenceDocument>()).promise };
  const refused = new MutationObserver(qc, savePreferencesMutation(qc, api)).mutate({ values: { workView: "board" } });
  while (!answer) await Promise.resolve();
  expect(qc.getQueryData<PreferenceDocument>(keys.preferences())?.defaults.workView).toBe("board");
  answer.reject(new Error("offline"));
  await expect(refused).rejects.toThrow("offline");
  expect(qc.getQueryData(keys.preferences())).toEqual(before);

  answer = undefined;
  const accepted = new MutationObserver(qc, savePreferencesMutation(qc, api)).mutate({ projectId: "p1", values: { groupBy: "none" } });
  while (!answer) await Promise.resolve();
  const server: PreferenceDocument = { defaults: { workView: "list" }, projects: { p1: { groupBy: "none" } } };
  answer.resolve(server);
  await accepted;
  expect(qc.getQueryData(keys.preferences())).toEqual(server);
});

test("the old board options in this browser move once to the person's defaults", () => {
  const stored = new Map<string, string>([["orchestra.work-board.alex", JSON.stringify({ showCancelled: true, showOlderDone: false })]]);
  const storage = { getItem: (key: string) => stored.get(key) ?? null, removeItem: (key: string) => void stored.delete(key) };
  const legacy = readLegacyWorkBoardPreferences("alex", storage);
  expect(legacy).toEqual({ showCancelled: true, showOlderDone: false });
  expect(readLegacyWorkBoardPreferences("sam", storage)).toBeNull();
  // Only an option that is on, and only when the person has no default for it yet.
  expect(legacyValuesToMove(legacy, { defaults: {}, projects: {} })).toEqual({ showCancelled: true });
  expect(legacyValuesToMove(legacy, { defaults: { showCancelled: false }, projects: {} })).toEqual({});
  expect(legacyValuesToMove(null, { defaults: {}, projects: {} })).toEqual({});
  dropLegacyWorkBoardPreferences("alex", storage);
  expect(readLegacyWorkBoardPreferences("alex", storage)).toBeNull();
  stored.set("orchestra.work-board.alex", "not json");
  expect(readLegacyWorkBoardPreferences("alex", storage)).toBeNull();
});
