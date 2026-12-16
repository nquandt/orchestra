import { expect, test } from "bun:test";
import { createElement, type ReactElement } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import type { LeadThread, Project } from "@orchestra/orchestra-contract";
import type { OrchestraApi } from "../src/api.ts";
const windowDescriptor = Object.getOwnPropertyDescriptor(globalThis, "window");
const documentDescriptor = Object.getOwnPropertyDescriptor(globalThis, "document");
const media = { matches: false, addEventListener: () => {}, removeEventListener: () => {} };
Object.defineProperty(globalThis, "window", { configurable: true, value: { matchMedia: () => media } });
Object.defineProperty(globalThis, "document", { configurable: true, value: { documentElement: { classList: { toggle: () => {}, contains: () => false } } } });
// Theme initialization reads window and document immediately, so the UI module must load after the test browser shim.
const [leadUi, sessionListUi] = await Promise.all([import("../src/lead.tsx"), import("../src/session-list.tsx")]);
if (windowDescriptor) Object.defineProperty(globalThis, "window", windowDescriptor);
else Reflect.deleteProperty(globalThis, "window");
if (documentDescriptor) Object.defineProperty(globalThis, "document", documentDescriptor);
else Reflect.deleteProperty(globalThis, "document");
const { defaultNewChatProjectId, DelegationPeek, DelegationSteps, LeadProjectPage, LeadReadOnlyContent } = leadUi;
const { OrchestraLeadThreadEntry } = sessionListUi;

/** The pages read the query cache: render them inside a client (a server render does not fetch). */
function inClient(element: ReactElement): ReactElement {
  return createElement(QueryClientProvider, { client: new QueryClient() }, element);
}


const thread: LeadThread = {
  id: "thread-1",
  leadId: "lead-1",
  projectId: "project-1",
  title: "Ship the dashboard",
  ownerUserId: "owner-1",
  ownerName: "Alex Example",
  sessionId: "lead-session-1",
  sandboxName: null,
  workItemId: "work-1",
  state: "open",
  visibility: "project",
  createdAt: "2026-11-29T10:00:00.000Z",
  lastActivityAt: "2026-11-29T10:01:00.000Z",
  children: [{
    id: "delegation-1",
    threadId: "thread-1",
    title: "Implement chart",
    workItemId: "work-2",
    model: null,
    reportMode: "reply",
    state: "proposed",
    childSessionId: null,
    resultState: null,
    resultSummary: "Long results are kept after the control actions. PR https://github.com/acme/demo/pull/12.",
    rollupState: null,
    createdAt: "2026-11-29T10:00:00.000Z",
    startedAt: null,
    endedAt: null,
    openRequests: [],
  }],
  openRequests: [],
};

const project: Project = {
  id: "project-1", name: "Project One", kind: "project", state: "active", version: 1, ownerId: "owner-1",
  createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z", archivedAt: null, role: "owner",
};
const workspace: Project = { ...project, id: "workspace-1", name: "Workspace", kind: "workspace" };

test("New thread defaults to Workspace unless the route names a writable project", () => {
  expect(defaultNewChatProjectId([project, workspace])).toBe(workspace.id);
  expect(defaultNewChatProjectId([workspace, project], project.id)).toBe(project.id);
  expect(defaultNewChatProjectId([project, { ...workspace, role: "viewer" }])).toBe(project.id);
  expect(defaultNewChatProjectId([workspace], "missing")).toBe(workspace.id);
});


test("project Threads keeps the composer and shows the thread list it is given", () => {
  const html = renderToStaticMarkup(inClient(createElement(LeadProjectPage, {
    api: {} as unknown as OrchestraApi,
    project,
    threadList: createElement("p", null, "The thread rows"),
  })));
  expect(html).toContain("The thread rows");
  expect(html).toContain("Start thread");
  expect(html).not.toMatch(/\bchats?\b/i);
  expect(html).toContain("Thread title (optional)");
  expect(html).toContain("Give the lead a goal");
  expect(html).not.toContain("Lead threads");
  expect(html).not.toContain("Mine");
  expect(html).not.toContain("All");
});

test("each child is one step with a state word, and Approve shows only when auto start is off", () => {
  const props = { thread, canAct: true, busy: false, selectedId: null, onSelect: () => {}, onAction: () => {} };
  const off = renderToStaticMarkup(createElement(DelegationSteps, { ...props, autoStart: false }));
  expect(off).toContain("Implement chart");
  expect(off).toContain("waiting for you");
  expect(off).toContain("bg-amber-500");
  expect(off).toContain("Approve");
  expect(off).toContain("Reject");
  // The step is one line; the summary is in the peek panel.
  expect(off).not.toContain("Long results");

  const on = renderToStaticMarkup(createElement(DelegationSteps, { ...props, autoStart: true }));
  expect(on).not.toContain("Approve");
  expect(on).not.toContain("Reject");
  const readOnly = renderToStaticMarkup(createElement(DelegationSteps, { ...props, autoStart: false, canAct: false }));
  expect(readOnly).not.toContain("Approve");
});

test("the child peek puts the controls before the summary and links only a safe result", () => {
  const html = renderToStaticMarkup(inClient(createElement(DelegationPeek, {
    api: {} as unknown as OrchestraApi,
    child: thread.children[0]!,
    projectId: "project-1",
    canAct: true,
    autoStart: false,
    busy: false,
    onAction: () => {},
    onClose: () => {},
  })));
  expect(html.indexOf("Approve")).toBeGreaterThanOrEqual(0);
  expect(html.indexOf("Approve")).toBeLessThan(html.indexOf("Long results"));
  expect(html).toContain("Open result link");
  expect(html).toContain("https://github.com/acme/demo/pull/12");
  expect(html).toContain("The child session has not started.");
  const readOnly = renderToStaticMarkup(inClient(createElement(DelegationPeek, {
    api: {} as unknown as OrchestraApi,
    child: { ...thread.children[0]!, state: "running", childSessionId: "child-1" },
    projectId: "project-1",
    canAct: false,
    autoStart: false,
    busy: false,
    onAction: () => {},
    onClose: () => {},
  })));
  expect(readOnly).not.toContain("Stop");
  expect(readOnly).not.toContain("Open session");
});


test("other members get an inference notice and sanitized read-only transcript without write controls", () => {
  const html = renderToStaticMarkup(createElement(LeadReadOnlyContent, {
    thread,
    items: [
      { seq: 1, id: "user-1", kind: "user", text: "Review the chart" },
      { seq: 2, id: "assistant-1", kind: "assistant", text: "I delegated the chart review." },
      { seq: 3, id: "tool-1", kind: "tool", toolName: "read", summary: "Read package metadata" },
    ],
    loading: false,
    error: null,
  }));
  expect(html).toContain("Read-only: this lead uses Alex Example’s inference.");
  expect(html).toContain("Review the chart");
  expect(html).toContain("I delegated the chart review.");
  expect(html).toContain("Read package metadata");
  expect(html).toContain("Implement chart");
  expect(html).not.toContain("raw output omitted");
  expect(html).not.toContain("Approve");
  expect(html).not.toContain("Reject");
  expect(html).not.toContain("Stop thread");
  expect(html).not.toContain("Open session");
});

test("thread list rows open a thread and mark the active thread", () => {
  const html = renderToStaticMarkup(createElement(OrchestraLeadThreadEntry, {
    thread,
    projectName: "Project One",
    active: true,
    unavailableSessionIds: new Set(),
    firstMessage: null,
  }));
  expect(html).toContain("Ship the dashboard");
  expect(html).toContain("Project One");
  expect(html).toContain("Needs you");
  expect(html).toContain('href="#/projects/project-1/threads/thread-1"');
  expect(html).toContain('aria-current="page"');
});

test("legacy generic thread titles use their first message and unavailable rows are not green", () => {
  const html = renderToStaticMarkup(createElement(OrchestraLeadThreadEntry, {
    thread: { ...thread, title: "Project lead thread" },
    projectName: "Project One",
    active: false,
    unavailableSessionIds: new Set(["lead-session-1"]),
    firstMessage: "Rebuild the sidebar\nKeep one chat list.",
  }));
  expect(html).toContain("Rebuild the sidebar");
  expect(html).toContain("Cannot open");
  expect(html).toContain("This thread cannot be opened");
  expect(html).toContain("bg-danger");
  expect(html).not.toContain("bg-emerald-500");
  expect(html).not.toContain("Project lead thread");
});
