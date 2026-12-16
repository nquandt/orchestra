import { expect, test } from "bun:test";
import type { LeadThread } from "@orchestra/orchestra-contract";
import { DEFAULT_LEAD_THREAD_TITLE, groupSharedLeadThreads, leadThreadDisplayTitle, leadThreadStatus, leadThreadTitleFromGoal, orderLeadThreads } from "../src/session-list-model.ts";
import { leadRolePrompt, leadSessionPrompt } from "@orchestra/orchestra-contract/lead-prompt.ts";
import { chatHeaderState, type LeadSessionState } from "../src/chat-view-model.ts";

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
    kind: "work",
    workItemId: "work-1",
    state: "open",
    visibility: "private",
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

test("a chat with an open request stays first until it is answered", () => {
  const asks = thread("asks", "2026-01-01T00:00:00.000Z", { openRequests: [{ requestId: "r1", kind: "question", createdAt: "2026-01-01T00:00:00.000Z" }] as LeadThread["openRequests"] });
  const childAsks = thread("child-asks", "2026-01-02T00:00:00.000Z", {
    children: [{ ...child("child-asks", "running", "2026-01-02T00:00:00.000Z"), openRequests: [{ requestId: "r2", kind: "question", createdAt: "2026-01-02T00:00:00.000Z" }] as LeadThread["openRequests"] }],
  });
  const proposed = thread("proposed", "2026-01-05T00:00:00.000Z", { children: [child("proposed", "proposed", "2026-01-05T00:00:00.000Z")] });
  const newest = thread("newest", "2026-01-06T00:00:00.000Z");
  expect(orderLeadThreads([newest, proposed, asks, childAsks]).map(({ id }) => id)).toEqual(["child-asks", "asks", "proposed", "newest"]);
  const answered = { ...asks, openRequests: [] };
  expect(orderLeadThreads([newest, answered]).map(({ id }) => id)).toEqual(["newest", "asks"]);
});

test("a failed child gives its lead thread the Failed status", () => {
  const failed = thread("failed-thread", "2026-01-01T00:00:00.000Z", {
    children: [child("failed-thread", "failed", "2026-01-01T00:00:00.000Z")],
  });

  expect(leadThreadStatus(failed)).toBe("Failed");
});

test("a thread whose session is not visible cannot appear as Running", () => {
  const unavailable = thread("unavailable-thread", "2026-01-01T00:00:00.000Z", { sessionId: "missing-session" });
  expect(leadThreadStatus(unavailable, new Set(["missing-session"]))).toBe("Cannot open");
});

test("shared sidebar groups include only project-visible chats owned by other people", () => {
  const ownShared = thread("own-shared", "2026-01-03T00:00:00.000Z", { ownerUserId: "reader", visibility: "project" });
  const otherPrivate = thread("other-private", "2026-01-02T00:00:00.000Z", { ownerUserId: "other", visibility: "private" });
  const otherShared = thread("other-shared", "2026-01-01T00:00:00.000Z", { ownerUserId: "other", visibility: "project" });

  expect([...groupSharedLeadThreads([ownShared, otherPrivate, otherShared], "reader")]).toEqual([
    ["project-1", [otherShared]],
  ]);
});

test("new thread titles use the first goal line and stop at a word within 60 characters", () => {
  expect(leadThreadTitleFromGoal("Ship the search flow\nAdd tests and docs.")).toBe("Ship the search flow");
  const title = leadThreadTitleFromGoal(`${"alpha ".repeat(20)}\nignored`);
  expect(title).toBe(Array(10).fill("alpha").join(" "));
  expect([...title].length).toBeLessThanOrEqual(60);
});

test("legacy generic thread titles use the first message when available", () => {
  expect(leadThreadDisplayTitle(DEFAULT_LEAD_THREAD_TITLE, "Rebuild the sidebar\nKeep one chat list.")).toBe("Rebuild the sidebar");
  expect(leadThreadDisplayTitle(DEFAULT_LEAD_THREAD_TITLE)).toBe(DEFAULT_LEAD_THREAD_TITLE);
});

test("a legacy title skips the lead role prompt and uses the person's initial request", () => {
  // The first message of a lead session, as services/orchestra-control/src/lead.ts builds it.
  const role = leadRolePrompt({ projectName: "factory", repos: ["acme/api"], tools: true });
  const first = leadSessionPrompt({
    projectName: "factory", repos: ["acme/api"], tools: true, title: DEFAULT_LEAD_THREAD_TITLE, workItemId: null,
    initialPrompt: "Ship the billing page\nWith tests.",
  });
  expect(leadThreadDisplayTitle(DEFAULT_LEAD_THREAD_TITLE, first)).toBe("Ship the billing page");
  expect(leadThreadDisplayTitle(DEFAULT_LEAD_THREAD_TITLE, `${role}\n\nInitial request:\n   `)).toBe(DEFAULT_LEAD_THREAD_TITLE);
  // A role prompt with no request in it (cut, or sent again) is no title.
  expect(leadThreadDisplayTitle(DEFAULT_LEAD_THREAD_TITLE, role)).toBe(DEFAULT_LEAD_THREAD_TITLE);
});

test("the sidebar row and the chat header give one chat the same state (one source)", () => {
  const open = thread("chat", "2026-01-01T00:00:00.000Z", { sessionId: "session-1" });
  const states = (status: LeadSessionState["status"], attention: LeadSessionState["attention"] = "none") =>
    new Map<string, LeadSessionState>([["session-1", { status, attention }]]);
  // The defect: an open chat whose Sand session is idle was "Running" in the sidebar and "idle" in the header.
  expect(leadThreadStatus(open, new Set(), states("idle"))).toBe("Idle");
  expect(chatHeaderState(open, { status: "idle", attention: "none" }).word).toBe("idle");
  expect(leadThreadStatus(open, new Set(), states("running"))).toBe("Running");
  expect(leadThreadStatus(open, new Set(), states("idle", "input"))).toBe("Needs you");
  expect(leadThreadStatus(open, new Set(), states("failed"))).toBe("Failed");
  // With no known session state, both say running while the chat is open.
  expect(leadThreadStatus(open)).toBe("Running");
  expect(chatHeaderState(open, null).word).toBe("running");
  // The mapping holds for every session state.
  const words: Record<string, string> = { "cannot open": "Cannot open", "waiting for you": "Needs you", failed: "Failed", running: "Running", idle: "Idle", done: "Idle" };
  for (const status of ["starting", "idle", "running", "paused", "moving", "failed", "archived"] as const) {
    for (const attention of ["none", "input"] as const) {
      const header = chatHeaderState(open, { status, attention });
      expect(leadThreadStatus(open, new Set(), states(status, attention))).toBe(words[header.word] as never);
    }
  }
});

test("the sidebar orders chats by the attention of their session state", () => {
  const idle = thread("idle", "2026-01-02T00:00:00.000Z", { sessionId: "s-idle" });
  const asks = thread("asks", "2026-01-01T00:00:00.000Z", { sessionId: "s-asks" });
  const states = new Map<string, LeadSessionState>([["s-idle", { status: "idle", attention: "none" }], ["s-asks", { status: "idle", attention: "input" }]]);
  expect(orderLeadThreads([idle, asks], new Set(), states).map(({ id }) => id)).toEqual(["asks", "idle"]);
});
