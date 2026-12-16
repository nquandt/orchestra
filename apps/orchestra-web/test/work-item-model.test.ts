import { expect, test } from "bun:test";
import type { WorkComment, WorkState, WorkTransition } from "@orchestra/orchestra-contract";
import {
  agentRunAction, assigneeText, flyoutActivity, itemRepositories, newItemRequest, newItemStatusOptions,
  priorityText, statusMoves, statusText, workItemKey, workItemLink,
} from "../src/work-item-model.ts";

const LABELS: Record<WorkState, string> = {
  proposed: "Proposed", ready: "Ready", in_work: "In progress", in_review: "In review", done: "Done", cancelled: "Cancelled",
};

test("the key of an item is a short form of its ID", () => {
  expect(workItemKey("wi_3f2a9c1b-0000-4000-8000-000000000000")).toBe("WI-3F2A9C");
  expect(workItemKey("item-1")).toBe("WI-ITEM1");
  expect(workItemKey("")).toBe("");
});

test("the link of an item is the full page, on the address of the app", () => {
  expect(workItemLink("https://orchestra.example/app/#/projects/p/work?item=w", "p 1", "wi_1"))
    .toBe("https://orchestra.example/app/#/projects/p%201/work/wi_1");
  expect(workItemLink("http://localhost:5173/", "p", "w")).toBe("http://localhost:5173/#/projects/p/work/w");
});

test("the status reads Open or Closed in simple issues, else the work state", () => {
  expect(statusText("in_work", "simple", LABELS)).toBe("Open");
  expect(statusText("cancelled", "simple", LABELS)).toBe("Closed");
  expect(statusText("in_review", "workflow", LABELS)).toBe("In review");
});

test("status moves follow the API transitions and the tracking mode", () => {
  expect(statusMoves("proposed", "workflow")).toEqual([{ action: "promote", label: "Ready" }, { action: "cancel", label: "Cancelled" }]);
  expect(statusMoves("ready", "workflow")).toEqual([{ action: "cancel", label: "Cancelled" }]);
  expect(statusMoves("in_review", "workflow").map(({ action }) => action)).toEqual(["done", "return", "cancel"]);
  expect(statusMoves("done", "workflow")).toEqual([]);
  expect(statusMoves("cancelled", "simple")).toEqual([]);
  expect(statusMoves("ready", "simple")).toEqual([{ action: "cancel", label: "Closed" }]);
  expect(statusMoves("in_review", "simple")).toEqual([{ action: "done", label: "Closed" }]);
});

test("priority, assignee and repos of the properties grid", () => {
  expect(priorityText(0)).toBe("No priority");
  expect(priorityText(3)).toBe("3");
  expect(assigneeText(null, null)).toBe("Not assigned");
  expect(assigneeText("settled", "alice")).toBe("Not assigned");
  expect(assigneeText("active", "alice")).toBe("Agent run (started by alice)");
  expect(assigneeText("held", null)).toBe("Agent run");
  expect(itemRepositories(null)).toEqual([]);
  expect(itemRepositories({
    branch: { prefix: "orchestra/", repositories: ["org/one"] },
    pullRequests: [
      { url: "https://github.com/org/one/pull/1", repository: "org/one", number: 1, head: null, base: null, draft: null },
      { url: "https://github.com/org/two/pull/2", repository: "org/two", number: 2, head: null, base: null, draft: null },
    ],
  })).toEqual(["org/one", "org/two"]);
});

test("the agent run button starts, resumes or cancels, only where it can", () => {
  const base = { state: "ready" as const, dispatchState: null, dispatchKnown: true, dispatchEnabled: true, writable: true };
  expect(agentRunAction(base)).toEqual({ kind: "start", label: "Start agent run" });
  expect(agentRunAction({ ...base, dispatchState: "settled" })?.kind).toBe("start");
  expect(agentRunAction({ ...base, dispatchState: "held" })).toEqual({ kind: "resume", label: "Resume agent run" });
  expect(agentRunAction({ ...base, dispatchState: "active" })?.kind).toBe("cancel");
  expect(agentRunAction({ ...base, dispatchEnabled: false })).toBeNull();
  expect(agentRunAction({ ...base, state: "proposed" })).toBeNull();
  expect(agentRunAction({ ...base, writable: false })).toBeNull();
  expect(agentRunAction({ ...base, dispatchKnown: false })).toBeNull();
});

test("the activity lists the run, the pull requests and the moves, newest first", () => {
  const transitions: WorkTransition[] = [
    { from: null, to: "proposed", cause: "created", actor: "u", at: "2026-12-01T10:00:00.000Z" },
    { from: "proposed", to: "ready", cause: "person_promoted", actor: "u", at: "2026-12-01T11:00:00.000Z" },
  ];
  const rows = flyoutActivity({
    transitions,
    dispatch: { state: "active", updatedAt: "2026-12-01T12:00:00.000Z", result: null, asking: true },
    pullRequests: [{ url: "https://github.com/org/one/pull/1", text: "Pull request org/one #1" }],
    submittedAt: null,
    statusLabel: (state) => LABELS[state],
    causeText: (cause) => cause.replace(/_/g, " "),
  });
  expect(rows.map(({ text }) => text)).toEqual([
    "Agent run · waiting for your answer",
    "Proposed → Ready · person promoted",
    "Created · Proposed",
    "Pull request org/one #1",
  ]);
  expect(rows[0]!.tone).toBe("warn");
  expect(rows[3]!.href).toBe("https://github.com/org/one/pull/1");
  const ended = flyoutActivity({
    transitions: [], dispatch: { state: "settled", updatedAt: "2026-12-01T12:00:00.000Z", result: "cancelled", asking: false },
    pullRequests: [], submittedAt: null, statusLabel: (state) => LABELS[state], causeText: (cause) => cause, limit: 1,
  });
  expect(ended).toEqual([{ key: "run", text: "Agent run · ended (cancelled)", at: "2026-12-01T12:00:00.000Z", tone: "neutral" }]);
});
test("person comments appear in the same newest-first activity stream as work history", () => {
  const transitions: WorkTransition[] = [
    { from: null, to: "proposed", cause: "created", actor: "owner", at: "2026-12-01T10:00:00.000Z" },
  ];
  const comments: WorkComment[] = [{
    id: "comment-1", projectId: "project-1", itemId: "item-1", author: "member-1", sessionId: "",
    authorKind: "person", text: "A note.", createdAt: "2026-12-01T11:00:00.000Z",
  }];
  const rows = flyoutActivity({
    transitions, dispatch: null, pullRequests: [], submittedAt: null, comments,
    statusLabel: (state) => LABELS[state], causeText: (cause) => cause,
  });
  expect(rows.map(({ key }) => key)).toEqual(["comment:comment-1", "move:0"]);
  expect(rows[0]).toMatchObject({ text: "A note.", commentAuthor: "member-1" });
});

test("the New work item dialog offers a status only in a workflow project", () => {
  expect(newItemStatusOptions("workflow")).toEqual(["proposed", "ready"]);
  expect(newItemStatusOptions("simple")).toEqual([]);
  expect(newItemStatusOptions("threads")).toEqual([]);
});

test("the create call of the dialog", () => {
  const draft = { title: "  Fix the board  ", brief: "- It works", status: "proposed" as const, priority: 2 };
  expect(newItemRequest(draft, "workflow", false)).toEqual({ title: "Fix the board", description: "- It works", priority: 2, state: "proposed" });
  // A run starts only from Ready; a simple issue is Ready.
  expect(newItemRequest(draft, "workflow", true)?.state).toBe("ready");
  expect(newItemRequest(draft, "simple", false)?.state).toBe("ready");
  expect(newItemRequest({ ...draft, title: "   " }, "workflow", false)).toBeNull();
  expect(newItemRequest(draft, "threads", false)).toBeNull();
  expect(newItemRequest({ ...draft, priority: 5000 }, "workflow", false)?.priority).toBe(1000);
  expect(newItemRequest({ ...draft, title: "x".repeat(300) }, "workflow", false)?.title.length).toBe(200);
});
