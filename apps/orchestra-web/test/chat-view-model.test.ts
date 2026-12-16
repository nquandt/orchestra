import { expect, test } from "bun:test";
import { LEAD_ROLE_OPENING, leadPromptText, leadRolePrompt, leadSessionPrompt, type LeadDelegation, type LeadThread, type LeadTranscript, type LeadTranscriptItem } from "@orchestra/orchestra-contract";
import {
  chatHeaderState,
  chatPreviewText,
  chatRowKey,
  delegationStepState,
  ESCAPE_STOP_WINDOW_MS,
  isLeadTaskTool,
  readOnlyRows,
  sessionPromptText,
  sandboxStateText,
  taskDelegation,
  threadPullRequests,
  lastChatMessage,
  leadCanStop,
  loadLastChatMessage,
  moveListFocus,
  pressEscape,
  renamedTitle,
} from "../src/chat-view-model.ts";

const request = { requestId: "r1", kind: "question", createdAt: "2026-01-01T00:00:00.000Z" } as LeadThread["openRequests"][number];

function child(state: LeadDelegation["state"], patch: Partial<LeadDelegation> = {}): LeadDelegation {
  return {
    id: `child-${state}`, threadId: "thread-1", title: "Child task", workItemId: "work-2", model: null, reportMode: "reply",
    state, childSessionId: null, resultState: null, resultSummary: null, rollupState: null,
    createdAt: "2026-01-01T00:00:00.000Z", startedAt: null, endedAt: null, openRequests: [], pullRequests: [], ...patch,
  };
}

function thread(patch: Partial<LeadThread> = {}): LeadThread {
  return {
    id: "thread-1", leadId: "lead-1", projectId: "project-1", ownerUserId: "owner-1", ownerName: "Owner", title: "Plan",
    sessionId: "session-1", sandboxName: null, kind: "work", workItemId: "work-1", state: "open", visibility: "private",
    createdAt: "2026-01-01T00:00:00.000Z", lastActivityAt: "2026-01-01T00:00:00.000Z", children: [], openRequests: [], ...patch,
  };
}

test("Esc twice within the window stops; one Esc, a late Esc or a clock going back only arms", () => {
  const first = pressEscape(null, 1_000);
  expect(first).toEqual({ stop: false, armedAt: 1_000 });
  expect(pressEscape(first.armedAt, 1_000 + ESCAPE_STOP_WINDOW_MS)).toEqual({ stop: true, armedAt: null });
  expect(pressEscape(first.armedAt, 1_200)).toEqual({ stop: true, armedAt: null });
  expect(pressEscape(first.armedAt, 1_001 + ESCAPE_STOP_WINDOW_MS)).toEqual({ stop: false, armedAt: 1_001 + ESCAPE_STOP_WINDOW_MS });
  expect(pressEscape(first.armedAt, 900)).toEqual({ stop: false, armedAt: 900 });
  expect(pressEscape(5, 10, 3)).toEqual({ stop: false, armedAt: 10 });
});

test("only a running or starting lead can be stopped", () => {
  expect(leadCanStop({ status: "running", attention: "none" })).toBe(true);
  expect(leadCanStop({ status: "starting", attention: "none" })).toBe(true);
  expect(leadCanStop({ status: "idle", attention: "none" })).toBe(false);
  expect(leadCanStop({ status: "archived", attention: "none" })).toBe(false);
  expect(leadCanStop(null)).toBe(false);
});

test("each child step has a word for its state", () => {
  expect(delegationStepState(child("proposed")).word).toBe("waiting for you");
  expect(delegationStepState(child("running", { openRequests: [request] }))).toEqual({ word: "waiting for you", tone: "attention" });
  expect(delegationStepState(child("approved"))).toEqual({ word: "starting", tone: "running" });
  expect(delegationStepState(child("running"))).toEqual({ word: "running", tone: "running" });
  expect(delegationStepState(child("ended"))).toEqual({ word: "done", tone: "done" });
  expect(delegationStepState(child("failed"))).toEqual({ word: "failed", tone: "failed" });
  expect(delegationStepState(child("rejected")).word).toBe("rejected");
  expect(delegationStepState(child("cancelled")).word).toBe("cancelled");
});

test("the header state puts what needs the person before running", () => {
  const idle = { status: "idle", attention: "none" } as const;
  expect(chatHeaderState(thread(), idle, true).word).toBe("cannot open");
  expect(chatHeaderState(thread({ state: "archived" }), idle).word).toBe("done");
  expect(chatHeaderState(thread(), { status: "failed", attention: "error" }).word).toBe("failed");
  expect(chatHeaderState(thread({ openRequests: [request] }), idle).word).toBe("waiting for you");
  expect(chatHeaderState(thread({ children: [child("proposed")] }), { status: "running", attention: "none" }).word).toBe("waiting for you");
  expect(chatHeaderState(thread(), { status: "idle", attention: "input" }).word).toBe("waiting for you");
  expect(chatHeaderState(thread({ children: [child("failed")] }), idle).word).toBe("failed");
  expect(chatHeaderState(thread(), { status: "running", attention: "none" }).word).toBe("running");
  expect(chatHeaderState(thread({ children: [child("running")] }), idle).word).toBe("running");
  expect(chatHeaderState(thread(), idle)).toEqual({ word: "idle", tone: "idle" });
  expect(chatHeaderState(thread({ state: "starting" }), null).word).toBe("running");
});

const user = (seq: number, text: string): LeadTranscriptItem => ({ seq, id: `u${seq}`, kind: "user", text });
const lead = (seq: number, text: string): LeadTranscriptItem => ({ seq, id: `a${seq}`, kind: "assistant", text });
const tool = (seq: number): LeadTranscriptItem => ({ seq, id: `t${seq}`, kind: "tool", toolName: "read", summary: "Read a file" });

test("the preview shows the last message of the person or the lead, else the last tool line", () => {
  expect(lastChatMessage([user(1, "Plan it"), lead(2, "Done."), tool(3), lead(4, "  ")])).toEqual(lead(2, "Done."));
  expect(lastChatMessage([tool(1), tool(2)])).toEqual(tool(2));
  expect(lastChatMessage([])).toBeNull();
  expect(chatPreviewText(null)).toBe("No messages yet.");
  expect(chatPreviewText(user(1, " Plan it \n"))).toBe("You: Plan it");
  expect(chatPreviewText(lead(2, "Done."))).toBe("Lead: Done.");
  expect(chatPreviewText(tool(3))).toBe("Tool: Read a file");
});

test("the preview reads every transcript page and keeps the last message", async () => {
  const pages: Record<number, LeadTranscript> = {
    0: { items: [user(1, "First")], nextAfter: 1, hasMore: true },
    1: { items: [lead(2, "Second")], nextAfter: 2, hasMore: true },
    2: { items: [tool(3)], nextAfter: 3, hasMore: false },
  };
  const asked: number[] = [];
  const page = async (after: number) => { asked.push(after); return pages[after]!; };
  expect(await loadLastChatMessage(page)).toEqual(lead(2, "Second"));
  expect(asked).toEqual([0, 1, 2]);
  expect(await loadLastChatMessage(page, 1)).toEqual(user(1, "First"));
  // A cursor that does not move ends the reading.
  const stuck = async () => ({ items: [tool(1)], nextAfter: 0, hasMore: true });
  expect(await loadLastChatMessage(stuck)).toEqual(tool(1));
  expect(await loadLastChatMessage(async () => ({ items: [], nextAfter: 0, hasMore: false }))).toBeNull();
});

test("j and k move one row and stop at the ends", () => {
  const keys = ["a", "b", "c"];
  expect(moveListFocus(keys, null, 1)).toBe("a");
  expect(moveListFocus(keys, null, -1)).toBe("c");
  expect(moveListFocus(keys, "a", 1)).toBe("b");
  expect(moveListFocus(keys, "c", 1)).toBe("c");
  expect(moveListFocus(keys, "a", -1)).toBe("a");
  expect(moveListFocus(keys, "gone", 1)).toBe("a");
  expect(moveListFocus([], null, 1)).toBeNull();
  expect(chatRowKey({ projectId: "p1", id: "c1" })).toBe("p1:c1");
});

test("a rename keeps a trimmed, changed title of at most 200 characters", () => {
  expect(renamedTitle("Plan", "  Ship it  ")).toBe("Ship it");
  expect(renamedTitle("Plan", " Plan ")).toBeNull();
  expect(renamedTitle("Plan", "   ")).toBeNull();
  expect(renamedTitle("Plan", "x".repeat(250))).toBe("x".repeat(200));
  const emoji = `${"x".repeat(199)}\u{1F600}`;
  expect(renamedTitle("Plan", emoji)).toBe("x".repeat(199));
});

const rolePrompt = leadRolePrompt({ projectName: "Web", repos: [], tools: true });

/** The real first prompt of a lead session, as the server sends it to Sand (leadSessionPrompt). */
const firstPrompt = (initialPrompt: string, title = "Project lead thread") =>
  leadSessionPrompt({ projectName: "Web", repos: ["acme/web"], tools: true, title, workItemId: null, initialPrompt });

test("the lead's role prompt never shows: only the person's request after it", () => {
  expect(firstPrompt("Ship the release.")).toStartWith(LEAD_ROLE_OPENING);
  expect(leadPromptText(firstPrompt("Ship the release."))).toBe("Ship the release.");
  expect(leadPromptText(firstPrompt("Ship it.\nWith tests."))).toBe("Ship it.\nWith tests.");
  expect(leadPromptText(rolePrompt)).toBeNull();
  expect(leadPromptText(firstPrompt("  "))).toBeNull();
  expect(leadPromptText("Please also check the tests.")).toBe("Please also check the tests.");
  // A person's message that only quotes "Initial request:" stays as it is; a request that quotes it stays whole.
  expect(leadPromptText("Initial request:\nhello")).toBe("Initial request:\nhello");
  expect(leadPromptText(firstPrompt("Fix this:\n\nInitial request:\nold"))).toBe("Fix this:\n\nInitial request:\nold");
});

test("the role prompt is known by its prompt ID: the thread's request shows in its place", () => {
  const thread = { firstPromptId: "p1", initialPrompt: "Ship the release." };
  expect(leadPromptText(firstPrompt("Ship the release."), { promptId: "p1", thread })).toBe("Ship the release.");
  // Cut text (a role prompt with no request in it) still shows the request by its ID.
  expect(leadPromptText(rolePrompt.slice(0, 200), { promptId: "p1", thread })).toBe("Ship the release.");
  expect(leadPromptText("Another prompt", { promptId: "p2", thread })).toBe("Another prompt");
  // An older server sends no request: the text rule.
  expect(leadPromptText(firstPrompt("Ship it."), { promptId: "p1", thread: { firstPromptId: "p1" } })).toBe("Ship it.");
  expect(leadPromptText(firstPrompt("Ship it."), { promptId: "p1", thread: { firstPromptId: null, initialPrompt: "x" } })).toBe("Ship it.");
  // A session that is not a known thread (a project session, the live session of a work item).
  expect(sessionPromptText({ text: firstPrompt("Ship it.") })).toBe("Ship it.");
  expect(sessionPromptText({ text: "Hello" })).toBe("Hello");
});

test("the chat preview shows the person's request, never the role prompt", () => {
  expect(chatPreviewText(lastChatMessage([user(1, firstPrompt("Ship the release."))]))).toBe("You: Ship the release.");
  expect(chatPreviewText(lastChatMessage([user(1, firstPrompt("Ship the release.")), tool(2)]))).toBe("You: Ship the release.");
  expect(lastChatMessage([user(1, rolePrompt)])).toBeNull();
  expect(lastChatMessage([user(1, rolePrompt), tool(2)])).toEqual(tool(2));
});

test("a lead_delegate call is a task, with or without a server prefix", () => {
  expect(isLeadTaskTool("lead_delegate")).toBe(true);
  expect(isLeadTaskTool("mcp__orchestra__lead_delegate")).toBe(true);
  expect(isLeadTaskTool("orchestra_lead_delegate")).toBe(true);
  expect(isLeadTaskTool("lead_delegates")).toBe(false);
  expect(isLeadTaskTool("bad_lead_delegate_x")).toBe(false);
  expect(isLeadTaskTool("read")).toBe(false);
});

test("a task call finds its child by the ID in the output, else by its title, oldest first", () => {
  const first = child("done", { id: "d1", title: "Fix CI", createdAt: "2026-01-01T00:00:00.000Z" });
  const second = child("running", { id: "d2", title: "Fix CI", createdAt: "2026-01-02T00:00:00.000Z" });
  const children = [second, first];
  expect(taskDelegation({ type: "other", input: { title: "Fix CI" }, output: { id: "d2", title: "Fix CI" } }, children)).toBe(second);
  expect(taskDelegation({ type: "other", input: { title: "Fix CI" }, output: '{"delegation":{"id":"d2"}}' }, children)).toBe(second);
  expect(taskDelegation({ type: "other", input: { title: " Fix CI " } }, children)).toBe(first);
  expect(taskDelegation({ type: "other", input: { title: "Other" } }, children)).toBeNull();
  expect(taskDelegation({ type: "other" }, children)).toBeNull();
  expect(taskDelegation({ type: "shell" }, children)).toBeNull();
});

test("the pull requests of a thread: each once, in the order of its children", () => {
  const pr = (number: number) => ({ url: `https://github.com/acme/app/pull/${number}`, repository: "acme/app", number, head: null, base: null, draft: false });
  const value = thread({ children: [child("done", { id: "a", pullRequests: [pr(1), pr(2)] }), child("running", { id: "b", pullRequests: [pr(2), pr(3)] })] });
  expect(threadPullRequests(value).map((entry) => entry.number)).toEqual([1, 2, 3]);
  expect(threadPullRequests(thread())).toEqual([]);
});

test("the sandbox line of the context column", () => {
  expect(sandboxStateText(thread({ state: "archived" }), null)).toBe("Stopped: the thread is archived.");
  expect(sandboxStateText(thread({ state: "starting" }), null)).toBe("Starting.");
  expect(sandboxStateText(thread(), null)).toBe("No sandbox yet.");
  expect(sandboxStateText(thread({ sandboxName: "box" }), null)).toBe("Not known: open the thread with your Sand sign-in.");
  expect(sandboxStateText(thread(), { status: "running", sandboxId: "x" })).toBe("Running: the lead works.");
  expect(sandboxStateText(thread(), { status: "idle", sandboxId: "x" })).toBe("Ready: the lead waits for you.");
  expect(sandboxStateText(thread(), { status: "idle" })).toBe("Saved, no compute: the next message starts it again.");
});

test("a read-only transcript hides the role prompt and folds tool runs in compact", () => {
  const items: LeadTranscriptItem[] = [
    { seq: 1, id: "u1", kind: "user", text: firstPrompt("Ship it.") },
    { seq: 2, id: "t1", kind: "tool", toolName: "read", summary: "a.ts" },
    { seq: 3, id: "t2", kind: "tool", toolName: "edit", summary: "a.ts" },
    { seq: 4, id: "a1", kind: "assistant", text: "Done." },
    { seq: 5, id: "u2", kind: "user", text: rolePrompt },
  ];
  const detailed = readOnlyRows(items, "detailed");
  expect(detailed.map((row) => row.type === "item" ? row.item.id : row.key)).toEqual(["u1", "t1", "t2", "a1"]);
  expect(detailed[0]).toEqual({ type: "item", item: { seq: 1, id: "u1", kind: "user", text: "Ship it." } });
  const compact = readOnlyRows(items, "compact");
  expect(compact.map((row) => row.type === "item" ? row.item.id : row.key)).toEqual(["u1", "steps:t1", "a1"]);
  expect(compact[1]).toMatchObject({ type: "steps", items: [{ id: "t1" }, { id: "t2" }] });
});
