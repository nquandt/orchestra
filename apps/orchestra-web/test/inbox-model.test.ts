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
  subjectMarkKey,
  uniquePullRequests,
  updateSubject,
} from "../src/inbox-model.ts";
import { marksAfterDismiss, marksAfterSnooze } from "../src/inbox-marks.ts";
import { hiddenNeedsYouKeys, needsYouCardKey, needsYouItemKey } from "../src/needs-you-model.ts";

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
  expect(updateEntry(update("g", "work_comment", "2026-12-15T10:00:00.000Z", { summary: "A person left a note." }))).toMatchObject({ kind: "Comment", mark: "•", tone: "neutral", line: "A person left a note." });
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
  // The updates are of one item: one entry, without the update that was hidden one by one (an older mark).
  expect(groups.updates.map((entry) => entry.key)).toEqual([subjectMarkKey("item:p1:i9", "new")]);
  expect(groups.updates[0]!.earlier).toBe(0);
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
  // The two updates are of one item: Updates has one entry; All shows the failed run once, with its subject's history.
  expect(entriesOfTab(withFailed, "updates")).toHaveLength(1);
  const all = entriesOfTab(withFailed, "all");
  expect(all.map((entry) => entry.key)).toEqual([updateEntryKey({ id: "f" }), needsYouCardKey(question)]);
  expect(all[0]!.history.map((event) => event.key)).toEqual(["update:f", "update:d"]);
  expect(all[0]!.earlier).toBe(1);
  expect(all[0]!.markKeys).toEqual(["update:f", subjectMarkKey("item:p1:i9", "f")]);
});

const prA = { url: "https://github.com/acme/app/pull/7", repository: "acme/app", number: 7, head: null, base: null, draft: null };
const prB = { url: "https://github.com/acme/app/pull/8", repository: "acme/app", number: 8, head: null, base: null, draft: null };

test("Updates has one entry per subject: the newest event, a count of the earlier ones, the history and each pull request once", () => {
  const updates = [
    update("run1", "run_done", "2026-12-15T09:00:00.000Z", { itemId: "i1", title: "Release", pullRequests: [prA] }),
    update("done1", "work_done", "2026-12-15T11:00:00.000Z", { itemId: "i1", title: "Release", pullRequests: [prA, prB] }),
    update("fail1", "run_failed", "2026-12-15T08:00:00.000Z", { itemId: "i1", title: "Release", result: "deadline" }),
    // Children of one lead thread: one subject, the thread.
    update("c1", "child_done", "2026-12-15T10:00:00.000Z", { itemId: "i5", threadId: "t1", title: "Child A", summary: "Built it." }),
    update("c2", "child_failed", "2026-12-15T10:30:00.000Z", { itemId: "i6", threadId: "t1", title: "Child B", result: "harness_error" }),
    update("other", "work_done", "2026-12-15T07:00:00.000Z", { itemId: "i2", title: "Other" }),
  ];
  const groups = inboxEntries({ cards: [], updates, itemStates: new Map(), hidden: new Set() });
  expect(groups.updates.map((entry) => entry.subject)).toEqual(["item:p1:i1", "thread:p1:t1", "item:p1:i2"]);
  const [item, thread, other] = groups.updates;
  expect(item).toMatchObject({ kind: "Work done", key: subjectMarkKey("item:p1:i1", "done1"), earlier: 2, markKeys: [subjectMarkKey("item:p1:i1", "done1")] });
  expect(item!.history.map((event) => `${event.kind} · ${event.line}`)).toEqual([
    "Work done · Moved to Done.", "Run done · Submitted for review.", "Run failed · The session reached its time limit.",
  ]);
  expect(item!.pullRequests.map((pr) => pr.number)).toEqual([7, 8]);
  expect(thread).toMatchObject({ kind: "Child failed", title: "Child B", threadId: "t1", earlier: 1 });
  expect(thread!.history.map((event) => event.title)).toEqual(["Child B", "Child A"]);
  expect(other!.earlier).toBe(0);
  expect(updateSubject({ projectId: "p", itemId: "i", threadId: null })).toBe("item:p:i");
  expect(uniquePullRequests([[prA], [prA, prB], [prB]])).toEqual([prA, prB]);
});

test("Done and Snooze cover the whole subject; a newer event brings it back with its history", () => {
  const first = [update("a", "run_done", "2026-12-15T09:00:00.000Z"), update("b", "work_done", "2026-12-15T10:00:00.000Z")];
  const entry = inboxEntries({ cards: [], updates: first, itemStates: new Map(), hidden: new Set() }).updates[0]!;
  const done = marksAfterDismiss({ dismissed: new Set(), snoozed: new Map() }, entry.markKeys);
  const hidden = hiddenNeedsYouKeys(done.dismissed, done.snoozed, 0);
  expect(inboxEntries({ cards: [], updates: first, itemStates: new Map(), hidden }).updates).toEqual([]);
  const later = [update("c", "run_failed", "2026-12-15T12:00:00.000Z"), ...first];
  const back = inboxEntries({ cards: [], updates: later, itemStates: new Map(), hidden }).updates;
  expect(back.map((candidate) => candidate.kind)).toEqual(["Run failed"]);
  expect(back[0]!.earlier).toBe(2);
  // Snooze: hidden until its end; Done of the same key ends the snooze.
  const snoozed = marksAfterSnooze({ dismissed: new Set(), snoozed: new Map() }, entry.markKeys, 5_000);
  expect(inboxEntries({ cards: [], updates: first, itemStates: new Map(), hidden: hiddenNeedsYouKeys(snoozed.dismissed, snoozed.snoozed, 4_999) }).updates).toEqual([]);
  expect(inboxEntries({ cards: [], updates: first, itemStates: new Map(), hidden: hiddenNeedsYouKeys(snoozed.dismissed, snoozed.snoozed, 5_000) }).updates).toHaveLength(1);
  expect(marksAfterDismiss(snoozed, entry.markKeys).snoozed.size).toBe(0);
  expect(marksAfterDismiss(snoozed, "x").dismissed).toEqual(new Set(["x"]));
});

test("All shows a Needs you card with the updates of its subject; Needs you cards stay one per card", () => {
  const states = new Map([[needsYouItemKey(question), "in_work"], [needsYouItemKey(review), "in_review"]]);
  const childQuestion: NeedsYouCard = { ...question, sessionId: "s3", delegationId: "d2", itemId: "i7", since: "2026-12-15T09:30:00.000Z" };
  states.set(needsYouItemKey(childQuestion), "in_work");
  const updates = [
    update("c1", "child_done", "2026-12-15T10:30:00.000Z", { itemId: "i5", threadId: "t1", title: "Child A", pullRequests: [prA] }),
    update("r1", "run_done", "2026-12-15T08:00:00.000Z", { itemId: "i2", title: "Review me", pullRequests: [{ ...prA, url: "https://github.com/acme/app/pull/4", number: 4 }] }),
    update("x", "work_done", "2026-12-15T06:00:00.000Z", { itemId: "i8", title: "Elsewhere" }),
  ];
  const groups = inboxEntries({ cards: [question, childQuestion, review], updates, itemStates: states, hidden: new Set() });
  expect(groups.needs).toHaveLength(3);
  const all = entriesOfTab(groups, "all");
  expect(all.map((entry) => entry.key)).toEqual([needsYouCardKey(question), needsYouCardKey(childQuestion), needsYouCardKey(review), subjectMarkKey("item:p1:i8", "x")]);
  // The lead question takes the thread's updates (the first card of the subject); the review takes its item's.
  expect(all[0]).toMatchObject({ earlier: 1, markKeys: [needsYouCardKey(question), subjectMarkKey("thread:p1:t1", "c1")] });
  expect(all[0]!.pullRequests).toEqual([prA]);
  expect(all[1]!.earlier).toBe(0);
  expect(all[2]!.history.map((event) => event.key)).toEqual(["update:r1"]);
  // The review's pull request and the run's are the same: once.
  expect(all[2]!.pullRequests).toHaveLength(1);
  // In Needs you alone the cards have no history.
  expect(entriesOfTab(groups, "needs").every((entry) => entry.earlier === 0 && entry.markKeys.length === 1)).toBe(true);
});
