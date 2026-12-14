import { expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { LeadThread } from "@orchestra/orchestra-contract";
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
const { LeadDelegations, LeadListLayout, LeadOwnerFilterControl, LeadReadOnlyContent, LeadThreadRows } = leadUi;
const { OrchestraProjectLeadEntry } = sessionListUi;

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

test("Lead list renders thread summaries and keeps its composer fixed below one scroll area", () => {
  const rows = createElement(LeadThreadRows, {
    projectId: "project-1",
    currentUserId: "viewer-2",
    threads: [thread],
    previews: new Map([[thread.id, { status: "needs you", line: "The design is ready for review." }]]),
  });
  const html = renderToStaticMarkup(createElement(LeadListLayout, {
    children: rows,
    composer: createElement("form", { "aria-label": "Start a lead thread" }, createElement("textarea", { "aria-label": "Prompt" })),
  }));
  expect(html).toContain("Ship the dashboard");
  expect(html).toContain("needs you");
  expect(html).toContain("The design is ready for review.");
  expect(html).toContain("Alex Example");
  expect(html).toContain("overflow-y-auto");
  expect(html).toContain("overflow-x-hidden");
  expect(html).toContain("shrink-0 border-t");
  expect(html.indexOf("overflow-y-auto")).toBeLessThan(html.indexOf("Start a lead thread"));
});

test("proposed child controls precede summaries and only render when auto start is off", () => {
  const off = renderToStaticMarkup(createElement(LeadDelegations, {
    thread,
    projectId: "project-1",
    autoStart: false,
    busyId: null,
    onAction: () => {},
  }));
  expect(off.indexOf("Approve")).toBeGreaterThanOrEqual(0);
  expect(off.indexOf("Approve")).toBeLessThan(off.indexOf("Long results"));
  expect(off).toContain("Reject");
  expect(off).toContain("Open result link");
  expect(off).toContain("https://github.com/acme/demo/pull/12");

  const on = renderToStaticMarkup(createElement(LeadDelegations, {
    thread,
    projectId: "project-1",
    autoStart: true,
    busyId: null,
    onAction: () => {},
  }));
  expect(on).not.toContain("Approve");
  expect(on).not.toContain("Reject");
});

test("Lead owner filter exposes Mine and All", () => {
  const html = renderToStaticMarkup(createElement(LeadOwnerFilterControl, { value: "all", onChange: () => {} }));
  expect(html).toContain("Mine");
  expect(html).toContain("All");
  expect(html).toContain('aria-label="Thread owner filter"');
});

test("other members get an inference notice and sanitized read-only transcript without write controls", () => {
  const html = renderToStaticMarkup(createElement(LeadReadOnlyContent, {
    api: { delegationTranscript: async () => ({ items: [], nextAfter: 0, hasMore: false }) } as unknown as OrchestraApi,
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
  expect(html).not.toContain("raw output omitted");
  expect(html).not.toContain("Approve");
  expect(html).not.toContain("Reject");
  expect(html).not.toContain("Stop thread");
  expect(html).not.toContain("Open session");
});

test("project Lead entry is pinned by owner-level status and need count", () => {
  const html = renderToStaticMarkup(createElement(OrchestraProjectLeadEntry, {
    project: { id: "project-1", name: "Project One", canCreate: true },
    threads: [thread, { ...thread, id: "thread-other", ownerUserId: "owner-2", ownerName: "Other Owner" }],
    active: true,
    currentUserId: "owner-1",
  }));
  expect(html).toContain("Project One · Lead");
  expect(html).toContain("1 need you");
  expect(html).toContain('aria-label="Project One Lead, 1 need you"');
  expect(html).toContain('aria-current="page"');
});
