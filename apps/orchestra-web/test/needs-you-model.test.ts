import { expect, test } from "bun:test";
import type { NeedsYouCard } from "@orchestra/orchestra-contract";
import { needsYouCardKey, needsYouItemIsTerminal, orderNeedsYouCards } from "../src/needs-you-model.ts";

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
