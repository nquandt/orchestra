import { expect, test } from "bun:test";
import type { LeadThread } from "@orchestra/orchestra-contract";
import { leadThreadStatus, orderLeadThreads } from "../src/session-list-model.ts";

function thread(id: string, lastActivityAt: string, patch: Partial<LeadThread> = {}): LeadThread {
  return {
    id,
    leadId: "lead-1",
    projectId: "project-1",
    ownerUserId: "owner-1",
    ownerName: "Owner",
    title: id,
    sessionId: null,
    sandboxName: null,
    workItemId: "work-1",
    state: "open",
    createdAt: lastActivityAt,
    lastActivityAt,
    children: [],
    openRequests: [],
    ...patch,
  };
}

function child(threadId: string, state: LeadThread["children"][number]["state"], createdAt: string): LeadThread["children"][number] {
  return {
    id: `${threadId}-child`,
    threadId,
    title: "Child task",
    workItemId: "work-2",
    model: null,
    reportMode: "reply",
    state,
    childSessionId: null,
    resultState: null,
    resultSummary: null,
    rollupState: null,
    createdAt,
    startedAt: null,
    endedAt: null,
    openRequests: [],
    pullRequests: [],
  };
}

test("lead threads needing you come first, then sort by most recent activity", () => {
  const olderWaiting = thread("older-waiting", "2026-01-02T00:00:00.000Z", {
    children: [child("older-waiting", "proposed", "2026-01-02T00:00:00.000Z")],
  });
  const newerWaiting = thread("newer-waiting", "2026-01-03T00:00:00.000Z", {
    children: [child("newer-waiting", "proposed", "2026-01-03T00:00:00.000Z")],
  });
  const newestOther = thread("newest-other", "2026-01-04T00:00:00.000Z");
  const olderOther = thread("older-other", "2026-01-01T00:00:00.000Z");

  expect(orderLeadThreads([olderOther, olderWaiting, newestOther, newerWaiting]).map(({ id }) => id)).toEqual([
    "newer-waiting",
    "older-waiting",
    "newest-other",
    "older-other",
  ]);
});

test("a failed child gives its lead thread the Failed status", () => {
  const failed = thread("failed-thread", "2026-01-01T00:00:00.000Z", {
    children: [child("failed-thread", "failed", "2026-01-01T00:00:00.000Z")],
  });

  expect(leadThreadStatus(failed)).toBe("Failed");
});
