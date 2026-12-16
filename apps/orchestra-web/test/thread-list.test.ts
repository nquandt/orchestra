import { expect, test } from "bun:test";
import type { LeadThread } from "@orchestra/orchestra-contract";
import { filterThreads, type ThreadListContext } from "../src/thread-list.tsx";

function makeThread({ id, projectId, ownerName, title, kind = "quick", state = "open", visibility = "private", children = [] }: {
  id: string;
  projectId: string;
  ownerName: string;
  title: string;
  kind?: LeadThread["kind"];
  state?: LeadThread["state"];
  visibility?: LeadThread["visibility"];
  children?: LeadThread["children"];
}): LeadThread {
  return {
    id,
    leadId: `lead-${id}`,
    projectId,
    ownerUserId: `owner-${id}`,
    ownerName,
    title,
    sessionId: null,
    sandboxName: null,
    kind,
    workItemId: kind === "work" ? `item-${id}` : null,
    state,
    visibility,
    createdAt: "2026-01-01T00:00:00.000Z",
    lastActivityAt: "2026-01-02T00:00:00.000Z",
    children,
    openRequests: [],
  };
}

const context: ThreadListContext = {
  data: {
    orderedThreads: [],
    sharedThreadsByProject: new Map(),
    unavailableSessionIds: new Set(),
    sessionStates: new Map(),
    titleSummaries: new Map(),
    runningSessionCounts: new Map(),
    loaded: true,
    loadError: null,
  },
  projectNames: new Map([["sample-alpha", "Northstar"], ["sample-beta", "Juniper"]]),
  hiddenKeys: new Set(),
  preview: null,
  onRowFocus: () => {},
  onRowBlur: () => {},
  onPrefetch: () => {},
  density: "comfortable",
};

const threads = [
  makeThread({ id: "quick-private", projectId: "sample-alpha", ownerName: "Sam Lee", title: "Old planning notes", state: "archived" }),
  makeThread({ id: "work-shared", projectId: "sample-beta", ownerName: "Mina Park", title: "Update the guide", kind: "work", visibility: "project" }),
  makeThread({
    id: "run-private", projectId: "sample-alpha", ownerName: "Sam Lee", title: "Release plan", visibility: "private",
    children: [{ state: "ended", openRequests: [] } as LeadThread["children"][number]],
  }),
];

test("Run includes a thread with child work even when its thread kind is Quick", () => {
  expect(filterThreads(threads, context, { kind: "run", status: null, projectId: null }).map((thread) => thread.id)).toEqual(["run-private"]);
});

test("thread filters combine state, project, starter, visibility, and title search locally", () => {
  expect(filterThreads(threads, context, {
    kind: "all",
    status: "Running",
    projectId: "sample-alpha",
    startedBy: "Sam Lee",
    visibility: "private",
    query: "release",
  }).map((thread) => thread.id)).toEqual(["run-private"]);
});
