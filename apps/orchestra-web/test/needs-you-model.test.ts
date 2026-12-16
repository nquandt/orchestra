import { expect, test } from "bun:test";
import type { NeedsYouCard } from "@orchestra/orchestra-contract";
import { cardNotifyKind, countNeedsYouCards, failedRunUpdates, hiddenNeedsYouKeys, needsYouCardKey, needsYouItemIsTerminal, needsYouItemKey, nextSnoozeEnd, orderNeedsYouCards, parseDismissedNeedsYou, parseSnoozedNeedsYou, serializeSnoozedNeedsYou } from "../src/needs-you-model.ts";

function timedOut(itemId: string, since: string): NeedsYouCard {
  return { kind: "timed_out", projectId: "project-1", itemId, title: itemId, reason: "pickup", since, submission: null };
}

test("Needs you cards sort newest first", () => {
  const older = timedOut("older", "2026-01-01T00:00:00.000Z");
  const newer = timedOut("newer", "2026-01-03T00:00:00.000Z");
  expect(orderNeedsYouCards([older, newer])).toEqual([newer, older]);
});

test("done and cancelled work items are terminal for Needs you cards", () => {
  expect(needsYouItemIsTerminal("done")).toBe(true);
  expect(needsYouItemIsTerminal("cancelled")).toBe(true);
  expect(needsYouItemIsTerminal("ready")).toBe(false);
  expect(needsYouCardKey(timedOut("item-1", "2026-01-01T00:00:00.000Z"))).toBe("project-1:item-1:timed_out");
});

test("the Inbox count leaves out dismissed cards and cards of done or cancelled items", () => {
  const open = timedOut("open", "2026-01-01T00:00:00.000Z");
  const done = timedOut("done", "2026-01-01T00:00:00.000Z");
  const checking = timedOut("checking", "2026-01-01T00:00:00.000Z");
  const dismissed = timedOut("dismissed", "2026-01-01T00:00:00.000Z");
  const states = new Map([[needsYouItemKey(open), "ready"], [needsYouItemKey(done), "done"], [needsYouItemKey(checking), "checking"], [needsYouItemKey(dismissed), "ready"]]);
  expect(countNeedsYouCards([open, done, checking, dismissed], states, new Set([needsYouCardKey(dismissed)]))).toBe(2);
  expect(countNeedsYouCards([], states, new Set())).toBe(0);
});

test("dismissed card keys read from saved JSON; anything else is none", () => {
  expect([...parseDismissedNeedsYou('["a", 1, "b"]')]).toEqual(["a", "b"]);
  expect(parseDismissedNeedsYou(null).size).toBe(0);
  expect(parseDismissedNeedsYou("{").size).toBe(0);
  expect(parseDismissedNeedsYou('{"a": 1}').size).toBe(0);
});

test("snoozed keys read from saved JSON; anything else is none", () => {
  expect([...parseSnoozedNeedsYou('{"a": 10, "b": "x", "c": 20}')]).toEqual([["a", 10], ["c", 20]]);
  expect(parseSnoozedNeedsYou(null).size).toBe(0);
  expect(parseSnoozedNeedsYou("[1]").size).toBe(0);
  expect(parseSnoozedNeedsYou("{").size).toBe(0);
  expect(serializeSnoozedNeedsYou(new Map([["a", 10], ["b", 30]]), 20)).toBe('{"b":30}');
});

test("the hidden keys are the dismissed ones and the ones snoozed until later; the count leaves them out", () => {
  const snoozed = new Map([["later", 200], ["ended", 50]]);
  expect([...hiddenNeedsYouKeys(new Set(["done"]), snoozed, 100)].sort()).toEqual(["done", "later"]);
  expect(nextSnoozeEnd(snoozed, 100)).toBe(200);
  expect(nextSnoozeEnd(snoozed, 300)).toBeNull();
  const open = timedOut("open", "2026-01-01T00:00:00.000Z");
  const snoozedCard = timedOut("snoozed", "2026-01-01T00:00:00.000Z");
  const states = new Map([[needsYouItemKey(open), "ready"], [needsYouItemKey(snoozedCard), "ready"]]);
  const marks = new Map([[needsYouCardKey(snoozedCard), 200]]);
  expect(countNeedsYouCards([open, snoozedCard], states, hiddenNeedsYouKeys(new Set(), marks, 100))).toBe(1);
  expect(countNeedsYouCards([open, snoozedCard], states, hiddenNeedsYouKeys(new Set(), marks, 250))).toBe(2);
});

test("the notify kinds of cards: questions, approvals and reviews; other cards always count", () => {
  const question: NeedsYouCard = { kind: "lead_question", projectId: "p", itemId: "q", title: "Q", threadId: "t", delegationId: null, sessionId: "s", requestKind: "question", since: "2026-01-01T00:00:00.000Z" };
  const approval: NeedsYouCard = { ...question, itemId: "a", requestKind: "permission" };
  const plan: NeedsYouCard = { ...question, itemId: "pl", requestKind: "plan" };
  const review: NeedsYouCard = { ...timedOut("r", "2026-01-01T00:00:00.000Z"), reason: "review" } as NeedsYouCard;
  const pickup = timedOut("pickup", "2026-01-01T00:00:00.000Z");
  expect([question, approval, plan, review, pickup].map(cardNotifyKind)).toEqual(["questions", "approvals", "approvals", "reviews", null]);
  const cards = [question, approval, review, pickup];
  expect(countNeedsYouCards(cards, new Map(), new Set(), ["questions", "approvals", "reviews"])).toBe(4);
  expect(countNeedsYouCards(cards, new Map(), new Set(), ["questions"])).toBe(2);
  expect(countNeedsYouCards(cards, new Map(), new Set(), [])).toBe(1);
  expect(countNeedsYouCards(cards, new Map(), new Set())).toBe(4);
});

test("failed runs need the person only with failed-runs, and not when dismissed", () => {
  const updates = [
    { id: "a", kind: "run_failed" }, { id: "b", kind: "child_failed" }, { id: "c", kind: "run_done" }, { id: "a", kind: "run_failed" },
  ];
  expect(failedRunUpdates(updates, ["questions"], new Set())).toEqual([]);
  expect(failedRunUpdates(updates, ["failed-runs"], new Set()).map((update) => update.id)).toEqual(["a", "b"]);
  expect(failedRunUpdates(updates, ["failed-runs"], new Set(["update:b"])).map((update) => update.id)).toEqual(["a"]);
  expect(failedRunUpdates(null, ["failed-runs"], new Set())).toEqual([]);
});
