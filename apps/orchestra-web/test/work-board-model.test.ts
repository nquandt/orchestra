import { expect, test } from "bun:test";
import { dependencyCountText, isOldSession, recordNote, workBoardColumns, workCardRepository, workCardSessionChip, workItemsForColumn } from "../src/work-board-model.ts";

const now = Date.parse("2026-12-15T12:00:00.000Z");
const items = [
  { id: "proposed", state: "proposed", updatedAt: "2026-12-15T11:00:00.000Z" },
  { id: "recent", state: "done", updatedAt: "2026-12-08T12:00:00.000Z" },
  { id: "old", state: "done", updatedAt: "2026-12-07T11:59:59.999Z" },
  { id: "cancelled", state: "cancelled", updatedAt: "2026-12-15T11:00:00.000Z" },
] as const;

test("the board hides cancelled items and keeps only the last seven days of Done", () => {
  expect(workBoardColumns(false)).toEqual(["proposed", "ready", "in_work", "in_review", "done"]);
  expect(workBoardColumns(true)).toContain("cancelled");
  expect(workItemsForColumn(items, "done", false, now).map(({ id }) => id)).toEqual(["recent"]);
  expect(workItemsForColumn(items, "done", true, now).map(({ id }) => id)).toEqual(["recent", "old"]);
  expect(workBoardColumns(true).at(-1)).toBe("cancelled");
});

test("dependency counts use singular grammar for one", () => {
  expect([1, 2].map(dependencyCountText)).toEqual(["1 dependency", "2 dependencies"]);
});

test("a card shows a session chip only for a live session or one that needs the person", () => {
  const chip = (dispatchState: Parameters<typeof workCardSessionChip>[0]["dispatchState"], waiting = false, sandSessionConfigured = true) =>
    workCardSessionChip({ dispatchState, hasSession: true, waiting, sandSessionConfigured });
  expect(chip(null)).toBeNull();
  expect(chip(undefined)).toBeNull();
  // An ended session (an old cancelled session on a Ready card, the session of a Done card): no chip.
  expect(chip("settled")).toBeNull();
  expect(chip("requested")).toEqual({ label: "Starting", tone: "info" });
  expect(chip("active")).toEqual({ label: "Running", tone: "info" });
  expect(chip("retry_wait")).toEqual({ label: "Waiting to retry", tone: "info" });
  expect(chip("held")).toEqual({ label: "Failed", tone: "danger" });
  expect(chip("active", true)).toEqual({ label: "Waiting for you", tone: "warn" });
  expect(chip("active", false, false)).toEqual({ label: "Cannot open", tone: "info" });
  expect(workCardSessionChip({ dispatchState: "requested", hasSession: false, waiting: false, sandSessionConfigured: false })).toEqual({ label: "Starting", tone: "info" });
});

test("a card shows a repository only when the item names one, never a repository of the project", () => {
  const pullRequest = { url: "https://github.com/acme/web/pull/3", repository: "acme/web", number: 3, head: null, base: null, draft: null };
  const at = "2026-12-15T10:00:00.000Z";
  expect(workCardRepository({ submission: null })).toBeNull();
  expect(workCardRepository({})).toBeNull();
  expect(workCardRepository({ submission: { kind: "external", ref: "u", submittedAt: at, branch: null, pullRequests: [] } })).toBeNull();
  expect(workCardRepository({ submission: { kind: "external", ref: "u", submittedAt: at, branch: null, pullRequests: [pullRequest] } })).toBe("acme/web");
  expect(workCardRepository({ submission: { kind: "report", ref: "s", submittedAt: at, branch: { prefix: "w/", repositories: ["acme/api"] }, pullRequests: [pullRequest] } })).toBe("acme/api");
});

test("the peek collapses an ended session that did not make the current submission", () => {
  const dispatch = (state: "settled" | "active", sessionId: string | null, runs: string[] = []) => ({ state, sessionId, runs: runs.map((id) => ({ sessionId: id })) });
  expect(isOldSession(dispatch("active", "s1"), null)).toBe(false);
  expect(isOldSession(dispatch("settled", "s1"), null)).toBe(true);
  expect(isOldSession(dispatch("settled", "s1"), { kind: "external", ref: "person" })).toBe(true);
  expect(isOldSession(dispatch("settled", "s2", ["s1", "s2"]), { kind: "report", ref: "s1" })).toBe(false);
  expect(isOldSession(dispatch("settled", "s2"), { kind: "report", ref: "s2" })).toBe(false);
  expect(isOldSession(dispatch("settled", "s3", ["s3"]), { kind: "report", ref: "other" })).toBe(true);
});

test("the note of a recorded item is the newest comment of the recorder with no session", () => {
  expect(recordNote(null, "alice")).toBeNull();
  expect(recordNote([
    { author: "alice", sessionId: "session-1", text: "agent", createdAt: "2026-12-15T13:00:00.000Z" },
    { author: "alice", sessionId: "", text: "first", createdAt: "2026-12-15T10:00:00.000Z" },
    { author: "alice", sessionId: "", text: "second", createdAt: "2026-12-15T11:00:00.000Z" },
    { author: "bob", sessionId: "", text: "other person", createdAt: "2026-12-15T12:00:00.000Z" },
  ], "alice")).toBe("second");
});
