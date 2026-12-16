// The canvas queries on the host (the viewer's API client, the page's project), the navigation and the files.
import { describe, expect, test } from "bun:test";
import type { CanvasList, DispatchDetail, LeadThread, NeedsYouCard, ProjectRepo, WorkItem } from "@orchestra/orchestra-contract";
import { BUILTIN_CANVAS } from "../src/canvas/builtin.ts";
import { agentRunsView, canvasQuerySource, inboxView, pullRequestsView, repoHealthView, threadsView, workItemsView } from "../src/canvas/data.ts";
import { routeOfTarget } from "../src/canvas/navigate.ts";
import { activeCanvasId, canvasFileName, canvasFileText, parseCanvasFile } from "../src/canvas/overview-model.ts";
import type { OrchestraApi } from "../src/api.ts";

const NOW = Date.parse("2026-12-15T12:00:00Z");
const at = (hoursAgo: number) => new Date(NOW - hoursAgo * 3_600_000).toISOString();

const thread = (id: string, owner: string, state: LeadThread["state"], hoursAgo: number, openRequests = 0): LeadThread => ({
  id, projectId: "p1", ownerUserId: owner, ownerName: owner, title: `Thread ${id}`, workItemId: null, state, visibility: "project",
  kind: "work", createdAt: at(hoursAgo + 1), lastActivityAt: at(hoursAgo), children: [], openRequests: Array.from({ length: openRequests }, () => ({})) as never,
} as unknown as LeadThread);

const dispatch = (id: string, state: DispatchDetail["state"], runs: { started: number; ended: number | null }[], prs: string[] = []): DispatchDetail => ({
  id, projectId: "p1", itemId: `w-${id}`, title: `Item ${id}`, state, result: null, tries: runs.length, sessionId: null, requestedBy: "u1",
  createdAt: at(100), updatedAt: at(runs[0]?.started ?? 50),
  runs: runs.map((run, index) => ({ try: index + 1, sessionId: `s${index}`, startedAt: at(run.started), endedAt: run.ended === null ? null : at(run.ended), endCode: null })),
  openRequests: [],
  pullRequests: prs.map((url) => ({ url, repository: url.split("#")[0]!, number: Number(url.split("#")[1]), head: "h", base: "main", draft: false })),
} as unknown as DispatchDetail);

describe("the views", () => {
  test("threads: mine by the viewer's id, open by default, newest first", () => {
    const threads = [thread("a", "u1", "open", 5), thread("b", "u2", "open", 1), thread("c", "u1", "archived", 2), thread("d", "u1", "starting", 1, 2)];
    const mine = threadsView(threads, { who: "mine", state: "open", limit: 20 }, "u1") as { id: string; waiting: number; kind: string }[];
    expect(mine.map((t) => t.id)).toEqual(["d", "a"]);
    expect(mine[0]!.waiting).toBe(2);
    expect(mine[0]!.kind).toBe("Work");
    expect((threadsView(threads, { who: "all", state: "all", limit: 2 }, "u1") as { id: string }[]).map((t) => t.id)).toEqual(["b", "d"]);
    // No viewer: no thread is "mine".
    expect(threadsView(threads, { who: "mine" }, null)).toEqual([]);
  });

  test("work items: state, search and limit", () => {
    const item = (id: string, title: string, state: WorkItem["state"]) => ({ id, title, state, priority: 0, createdAt: at(1), updatedAt: at(1), version: 1, claimHolder: null, returns: 0, cause: "", dependencyCount: 0 }) as unknown as WorkItem;
    const items = [item("1", "Fix CI", "ready"), item("2", "Docs", "ready"), item("3", "Fix deploy", "done")];
    expect((workItemsView(items, { state: "ready", search: "fix" }) as { id: string }[]).map((i) => i.id)).toEqual(["1"]);
    expect((workItemsView(items, { state: ["ready", "done"], limit: 2 }) as { id: string }[]).map((i) => i.id)).toEqual(["1", "2"]);
  });

  test("agent runs: running ones and recent ended ones, newest first", () => {
    const dispatches = [dispatch("a", "active", [{ started: 400, ended: 390 }, { started: 2, ended: null }]), dispatch("b", "settled", [{ started: 30, ended: 29 }])];
    const all = agentRunsView(dispatches, { days: 14, state: "all", limit: 50 }, NOW) as { dispatchId: string; try: number; running: boolean }[];
    expect(all.map((r) => [r.dispatchId, r.try])).toEqual([["a", 2], ["b", 1]]);
    expect((agentRunsView(dispatches, { state: "running" }, NOW) as unknown[]).length).toBe(1);
  });

  test("pull requests are deduplicated; repo health counts the open ones of active work", () => {
    const dispatches = [dispatch("a", "active", [{ started: 1, ended: null }], ["org/app#4", "org/lib#2"]), dispatch("b", "settled", [{ started: 9, ended: 8 }], ["org/app#4", "org/app#3"])];
    expect((pullRequestsView(dispatches, { limit: 50 }) as { url: string; active: boolean }[]).map((p) => [p.url, p.active])).toEqual([["org/app#4", true], ["org/lib#2", true], ["org/app#3", false]]);
    const repos = [{ repo: "org/lib", baseBranch: null, defaultBranch: "main", verified: false, position: 1 }, { repo: "org/app", baseBranch: "dev", defaultBranch: "main", verified: true, position: 0 }] as unknown as ProjectRepo[];
    expect(repoHealthView(repos, dispatches)).toEqual([
      { repo: "org/app", name: "app", baseBranch: "dev", verified: true, openPullRequests: 1, ci: null, live: null },
      { repo: "org/lib", name: "lib", baseBranch: "main", verified: false, openPullRequests: 1, ci: null, live: null },
    ]);
  });

  test("the inbox shows only the cards of the page's project", () => {
    const cards = [{ kind: "timed_out", projectId: "p1", itemId: "w1", title: "A", since: at(1) }, { kind: "timed_out", projectId: "p2", itemId: "w2", title: "B", since: at(1) }] as unknown as NeedsYouCard[];
    expect((inboxView(cards, "p1") as { itemId: string }[]).map((c) => c.itemId)).toEqual(["w1"]);
  });

  test("each query goes through the viewer's API client for the page's project", async () => {
    const asked: string[] = [];
    const api = new Proxy({}, {
      get: (_, name) => async (...args: unknown[]) => {
        asked.push(`${String(name)}(${args.join(",")})`);
        return name === "needsYou" ? [] : name === "projectMemory" ? { items: [], next: null } : name === "workHistory" || name === "completedByAgent" ? {} : [];
      },
    }) as unknown as OrchestraApi;
    for (const name of ["workItems", "threads", "agentRuns", "pullRequests", "inbox", "repoHealth", "memoryNotes", "workItemHistory", "metrics.completedByAgent"] as const) {
      const source = canvasQuerySource(name, { days: 7, bucket: "day" }, { api, projectId: "p1", meId: "u1", now: () => NOW });
      await source.options.queryFn();
    }
    expect(asked).toEqual([
      "workItems(p1)", "leadThreads(p1,all)", "dispatches(p1)", "dispatches(p1)", "needsYou()", "repositories(p1)", "dispatches(p1)",
      "projectMemory(p1)", "workHistory(p1,7)", "completedByAgent(p1,7,day)",
    ]);
  });
});

describe("navigation", () => {
  test("targets map to pages of the same project", () => {
    expect(routeOfTarget({ workItem: "w1" }, "p1")).toEqual({ page: "item", projectId: "p1", itemId: "w1" });
    expect(routeOfTarget({ thread: "t1" }, "p1")).toEqual({ page: "thread", projectId: "p1", threadId: "t1" });
    expect(routeOfTarget("inbox", "p1")).toEqual({ page: "inbox" });
    expect(routeOfTarget({ page: "work" }, "p1")).toEqual({ page: "project", id: "p1", tab: "work" });
    expect(routeOfTarget("new-thread", "p1")).toEqual({ page: "new-thread", projectId: "p1" });
  });
});

describe("the Overview page model", () => {
  const list = (over: Partial<CanvasList>): CanvasList => ({
    personal: [], templates: [], choice: { defaultCanvasId: null, templateId: null }, projectDefaultTemplateId: null, limits: { personal: 3, templates: 20, bytes: 65536 }, ...over,
  });
  const summary = (id: string) => ({ id }) as never;

  test("the first canvas: my default, my template, the project default, the built-in one", () => {
    expect(activeCanvasId(list({}))).toBe("builtin");
    expect(activeCanvasId(list({ templates: [summary("t1")], projectDefaultTemplateId: "t1" }))).toBe("t1");
    expect(activeCanvasId(list({ templates: [summary("t1"), summary("t2")], projectDefaultTemplateId: "t1", choice: { defaultCanvasId: null, templateId: "t2" } }))).toBe("t2");
    expect(activeCanvasId(list({ personal: [summary("c1")], templates: [summary("t1")], projectDefaultTemplateId: "t1", choice: { defaultCanvasId: "c1", templateId: null } }))).toBe("c1");
    // A choice that points at a deleted canvas falls through.
    expect(activeCanvasId(list({ choice: { defaultCanvasId: "gone", templateId: "gone" } }))).toBe("builtin");
  });

  test("export and import round-trip a .canvas.json file", () => {
    expect(canvasFileName({ name: "My Overview!" })).toBe("my-overview.canvas.json");
    expect(canvasFileName({ name: "***" })).toBe("canvas.canvas.json");
    const parsed = parseCanvasFile(canvasFileText(BUILTIN_CANVAS));
    expect(parsed.ok && parsed.document).toEqual(BUILTIN_CANVAS);
    expect(parseCanvasFile("{").ok).toBe(false);
    expect(parseCanvasFile(JSON.stringify({ ...BUILTIN_CANVAS, markup: "<script>x</script>" })).ok).toBe(false);
  });
});
