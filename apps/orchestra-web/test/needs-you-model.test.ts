import { expect, test } from "bun:test";
import type { NeedsYouCard } from "@orchestra/orchestra-contract";
import { countNeedsYouCards, needsYouCardKey, needsYouItemIsTerminal, needsYouItemKey, orderNeedsYouCards, parseDismissedNeedsYou } from "../src/needs-you-model.ts";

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
