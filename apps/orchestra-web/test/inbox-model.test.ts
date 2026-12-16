import { expect, test } from "bun:test";
import type { InboxUpdate, NeedsYouCard } from "@orchestra/orchestra-contract";
import {
  acceptsOwnWords,
  defaultSnooze,
  entriesOfTab,
  entryRoute,
  entryWhere,
  failureText,
  inboxEntries,
  keepSelection,
  moveSelection,
  needsYouEntry,
  selectionAfterRemoval,
  snoozeChoices,
  updateEntry,
  updateEntryKey,
} from "../src/inbox-model.ts";
import { needsYouCardKey, needsYouItemKey } from "../src/needs-you-model.ts";

const question: NeedsYouCard = {
  kind: "lead_question", projectId: "p1", itemId: "i1", title: "Release", threadId: "t1", delegationId: null,
  sessionId: "s1", requestKind: "question", since: "2026-12-15T10:00:00.000Z",
};
const approval: NeedsYouCard = { ...question, sessionId: "s2", delegationId: "d1", title: "Child", requestKind: "permission", since: "2026-12-15T11:00:00.000Z" };
const review: NeedsYouCard = {
  kind: "timed_out", projectId: "p1", itemId: "i2", title: "Review me", reason: "review", since: "2026-12-15T09:00:00.000Z",
  submission: { kind: "report", ref: "s9", submittedAt: "2026-12-14T09:00:00.000Z", branch: null, pullRequests: [{ url: "https://github.com/acme/app/pull/4", repository: "acme/app", number: 4, head: null, base: null, draft: false }] },
};
const held: NeedsYouCard = {
  kind: "dispatch_held", projectId: "p2", itemId: "i3", title: "Held", dispatchId: "x", reason: "deadline", since: "2026-12-15T08:00:00.000Z",
  version: 2, pullRequests: [], canSubmitForReview: false,
};

function update(id: string, kind: string, at: string, more: Partial<InboxUpdate> = {}): InboxUpdate {
  return { id, kind, projectId: "p1", itemId: "i9", title: `Update ${id}`, threadId: null, delegationId: null, sessionId: null, result: null, summary: null, at, pullRequests: [], ...more };
}

test("a Needs you card becomes an entry with its kind, mark and line", () => {
  expect(needsYouEntry(question)).toMatchObject({ key: needsYouCardKey(question), group: "needs", kind: "Question", mark: "?", threadId: "t1", line: "The lead asks a question." });
  expect(needsYouEntry(approval)).toMatchObject({ kind: "Approval", mark: "!", line: "A child session asks a permission." });
  expect(needsYouEntry(review)).toMatchObject({ kind: "Review", mark: "PR", tone: "info", threadId: null });
  expect(needsYouEntry(review).pullRequests).toHaveLength(1);
  expect(needsYouEntry(held)).toMatchObject({ kind: "Time limit reached", tone: "warn" });
  expect(needsYouEntry(held).line).toContain("time limit");
});

test("an update becomes an entry; an unknown kind is a plain update", () => {
  const pr = { url: "https://github.com/acme/app/pull/7", repository: "acme/app", number: 7, head: null, base: null, draft: null };
  expect(updateEntry(update("a", "work_done", "2026-12-15T10:00:00.000Z", { pullRequests: [pr] }))).toMatchObject({ key: "update:a", kind: "Work done", mark: "✓", line: "Pull request acme/app #7." });
  expect(updateEntry(update("b", "work_done", "2026-12-15T10:00:00.000Z", { result: "recorded" })).line).toBe("Recorded as done outside Orchestra.");
  expect(updateEntry(update("c", "run_done", "2026-12-15T10:00:00.000Z")).line).toBe("Submitted for review.");
  expect(updateEntry(update("d", "run_failed", "2026-12-15T10:00:00.000Z", { result: "start_failed" }))).toMatchObject({ kind: "Run failed", tone: "danger", line: "The session did not start in time." });
  expect(updateEntry(update("e", "child_done", "2026-12-15T10:00:00.000Z", { summary: "All good.", threadId: "t1" }))).toMatchObject({ line: "All good.", threadId: "t1" });
  expect(updateEntry(update("f", "pr_merged", "2026-12-15T10:00:00.000Z"))).toMatchObject({ kind: "Update", tone: "neutral" });
  expect(failureText("harness_error")).toBe("The session ended: harness_error.");
  expect(failureText(null)).toBe("The session failed.");
});

test("the Inbox shows open, not hidden entries, newest first, by tab", () => {
  const states = new Map<string, string>([
    [needsYouItemKey(question), "in_work"],
    [needsYouItemKey(review), "in_review"],
    [needsYouItemKey(held), "done"],
  ]);
  const updates = [update("old", "work_done", "2026-12-14T10:00:00.000Z"), update("new", "run_done", "2026-12-15T12:00:00.000Z"), update("new", "run_done", "2026-12-15T12:00:00.000Z")];
  const groups = inboxEntries({ cards: [review, question, approval, held], updates, itemStates: states, hidden: new Set([needsYouCardKey(approval), updateEntryKey({ id: "old" })]) });
  // The approval is hidden, the held card's item is done.
  expect(groups.needs.map((entry) => entry.title)).toEqual(["Release", "Review me"]);
  expect(groups.updates.map((entry) => entry.key)).toEqual(["update:new"]);
  expect(entriesOfTab(groups, "needs")).toHaveLength(2);
  expect(entriesOfTab(groups, "updates")).toHaveLength(1);
  expect(entriesOfTab(groups, "all").map((entry) => entry.group)).toEqual(["needs", "needs", "update"]);
  // A card whose board is still being read waits; an item that is not found shows.
  const waiting = inboxEntries({ cards: [question, review], updates: null, itemStates: new Map([[needsYouItemKey(question), "checking"], [needsYouItemKey(review), "unknown"]]), hidden: new Set() });
  expect(waiting.needs.map((entry) => entry.title)).toEqual(["Review me"]);
  expect(waiting.updates).toEqual([]);
});

test("j/k, the kept selection and the selection after Done or Snooze", () => {
  const groups = inboxEntries({ cards: [question, review], updates: [update("u", "work_done", "2026-12-15T07:00:00.000Z")], itemStates: new Map([[needsYouItemKey(question), "ready"], [needsYouItemKey(review), "in_review"]]), hidden: new Set() });
  const all = entriesOfTab(groups, "all");
  const [first, second, third] = all.map((entry) => entry.key);
  expect(keepSelection(all, null)).toBe(first!);
  expect(keepSelection(all, "gone")).toBe(first!);
  expect(keepSelection(all, second!)).toBe(second!);
  expect(keepSelection([], "x")).toBeNull();
  expect(moveSelection(all, first!, 1)).toBe(second!);
  expect(moveSelection(all, third!, 1)).toBe(third!);
  expect(moveSelection(all, first!, -1)).toBe(first!);
  expect(moveSelection(all, null, 1)).toBe(first!);
  expect(moveSelection([], null, 1)).toBeNull();
  expect(selectionAfterRemoval(all, second!)).toBe(third!);
  expect(selectionAfterRemoval(all, third!)).toBe(second!);
  expect(selectionAfterRemoval(all.slice(0, 1), first!)).toBeNull();
});

test("an entry opens its thread, else its work item; the place names the thread when it is not the title", () => {
  expect(entryRoute(needsYouEntry(question))).toEqual({ page: "thread", projectId: "p1", threadId: "t1" });
  expect(entryRoute(needsYouEntry(review))).toEqual({ page: "item", projectId: "p1", itemId: "i2" });
  // The lead of a quick thread has no work item: its question opens the thread.
  const quick = needsYouEntry({ ...question, itemId: null });
  expect(quick.itemId).toBeNull();
  expect(entryRoute(quick)).toEqual({ page: "thread", projectId: "p1", threadId: "t1" });
  expect(entryWhere(needsYouEntry(approval), "Platform", "Release")).toBe("Platform · Release");
  expect(entryWhere(needsYouEntry(question), "Platform", "Release")).toBe("Platform");
  expect(entryWhere(needsYouEntry(review), "Platform", undefined)).toBe("Platform");
});

test("snooze times are in local time; H is tomorrow at 08:00", () => {
  // A Wednesday afternoon.
  const now = new Date(2026, 11, 16, 15, 30, 0, 0);
  const choices = snoozeChoices(now);
  expect(choices.map((choice) => choice.id)).toEqual(["hour", "3-hours", "tomorrow", "monday"]);
  expect(choices[0]!.until - now.getTime()).toBe(60 * 60 * 1000);
  expect(new Date(defaultSnooze(now))).toEqual(new Date(2026, 11, 17, 8, 0, 0, 0));
  expect(new Date(choices[3]!.until)).toEqual(new Date(2026, 11, 21, 8, 0, 0, 0));
  // On a Monday, next Monday is a week later.
  expect(new Date(snoozeChoices(new Date(2026, 11, 21, 9, 0, 0, 0))[3]!.until)).toEqual(new Date(2026, 11, 28, 8, 0, 0, 0));
});

test("own words are for a question, or a choice that allows another answer, with one question", () => {
  expect(acceptsOwnWords({ kind: "question" })).toBe(true);
  expect(acceptsOwnWords({ kind: "choice", allowOther: true })).toBe(true);
  expect(acceptsOwnWords({ kind: "choice" })).toBe(false);
  expect(acceptsOwnWords({ kind: "permission" })).toBe(false);
  expect(acceptsOwnWords({ kind: "question", questions: [{}, {}] })).toBe(false);
  expect(acceptsOwnWords(undefined)).toBe(false);
});

test("Needs you follows the notify kinds: failed runs join it with failed-runs, and All shows them once", () => {
  const states = new Map([[needsYouItemKey(question), "ready"], [needsYouItemKey(approval), "ready"], [needsYouItemKey(review), "in_review"], [needsYouItemKey(held), "in_work"]]);
  const updates = [update("f", "run_failed", "2026-12-15T12:00:00.000Z"), update("d", "work_done", "2026-12-15T07:00:00.000Z")];
  const plain = inboxEntries({ cards: [question, approval, review, held], updates, itemStates: states, hidden: new Set(), notify: ["questions"] });
  expect(plain.needs.map((entry) => entry.key)).toEqual([needsYouCardKey(question), needsYouCardKey(held)]);
  const withFailed = inboxEntries({ cards: [question], updates, itemStates: states, hidden: new Set(), notify: ["questions", "failed-runs"] });
  expect(withFailed.needs.map((entry) => entry.key)).toEqual([updateEntryKey({ id: "f" }), needsYouCardKey(question)]);
  const all = entriesOfTab(withFailed, "all").map((entry) => entry.key);
  expect(all.filter((key) => key === updateEntryKey({ id: "f" }))).toHaveLength(1);
  expect(entriesOfTab(withFailed, "updates")).toHaveLength(2);
});
