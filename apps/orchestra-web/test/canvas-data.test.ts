// The canvas queries on the host (the viewer's API client, the page's project), the navigation and the files.
import { describe, expect, test } from "bun:test";
import { QueryClient } from "@tanstack/react-query";
import type { CanvasList, Dispatch, DispatchDetail, LeadThread, NeedsYouCard, ProjectRepo, WorkItem } from "@orchestra/orchestra-contract";
import { BUILTIN_CANVAS } from "../src/canvas/builtin.ts";
import { agentRunsView, canvasQuerySource, inboxView, observeCanvasQuery, pullRequestsView, repoHealthView, threadsView, workItemsView, type CanvasQuerySource } from "../src/canvas/data.ts";
import type { QueryResult } from "../src/canvas/bridge-host.ts";
import { routeOfTarget } from "../src/canvas/navigate.ts";
import { activeCanvasId, canvasFileName, canvasFileText, parseCanvasFile } from "../src/canvas/overview-model.ts";
import { describe as describeError, OrchestraApi, withDetailFields, type Auth } from "../src/api.ts";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// The real answers of orchestra-control (written and checked by services/orchestra-control/test/dispatch.test.ts).
const fixture = JSON.parse(readFileSync(join(import.meta.dir, "fixtures", "dispatches.json"), "utf8")) as {
  summaries: { items: Dispatch[] };
  detail: { items: DispatchDetail[] };
};

const NOW = Date.parse("2026-12-15T12:00:00Z");
const at = (hoursAgo: number) => new Date(NOW - hoursAgo * 3_600_000).toISOString();

const thread = (id: string, owner: string, state: LeadThread["state"], hoursAgo: number, openRequests = 0): LeadThread => ({
  id, projectId: "p1", ownerUserId: owner, ownerName: owner, title: `Thread ${id}`, workItemId: null, state, visibility: "project",
  kind: "work", createdAt: at(hoursAgo + 1), lastActivityAt: at(hoursAgo), children: [], openRequests: Array.from({ length: openRequests }, () => ({})) as never,
} as unknown as LeadThread);

/** `GET /v1/projects/{id}/dispatches`: the summaries (also what an older server answers to `?detail=1`). */
const summaries = fixture.summaries.items;
/** `GET /v1/projects/{id}/dispatches?detail=1`: an active dispatch (a question, a pull request) and a cancelled one. */
const details = fixture.detail.items;
/** One hour after the fixture's runs started. */
const FIXTURE_NOW = Date.parse("2026-11-28T13:00:00Z");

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
    const all = agentRunsView(details, { days: 14, state: "all", limit: 50 }, FIXTURE_NOW) as { title: string; try: number; running: boolean; waiting: number }[];
    expect(all.map((run) => [run.title, run.try, run.running, run.waiting])).toEqual([["Add the export button", 1, true, 1], ["Fix the login page", 1, false, 0]]);
    expect((agentRunsView(details, { state: "running" }, FIXTURE_NOW) as { title: string }[]).map((run) => run.title)).toEqual(["Add the export button"]);
    // Three weeks later the ended run is out of the 14 days; the running one stays.
    expect((agentRunsView(details, { days: 14 }, FIXTURE_NOW + 21 * 86_400_000) as { title: string }[]).map((run) => run.title)).toEqual(["Add the export button"]);
  });

  test("pull requests are deduplicated; repo health counts the open ones of active work", () => {
    const twice = [...details, { ...details[1]!, id: "dispatch-again" }];
    const pullRequests = pullRequestsView(twice, { limit: 50 }) as { url: string; active: boolean; repositoryName: string }[];
    expect(pullRequests.map((pullRequest) => [pullRequest.url, pullRequest.active, pullRequest.repositoryName])).toEqual([
      ["https://github.com/acme/api/pull/4", true, "api"], ["https://github.com/acme/api/pull/3", false, "api"],
    ]);
    const repos = [{ repo: "acme/web", baseBranch: null, defaultBranch: "main", verified: false, position: 1 }, { repo: "Acme/API", baseBranch: "dev", defaultBranch: "main", verified: true, position: 0 }] as unknown as ProjectRepo[];
    expect(repoHealthView(repos, details)).toEqual([
      { repo: "Acme/API", name: "API", baseBranch: "dev", verified: true, openPullRequests: 1, ci: null, live: null },
      { repo: "acme/web", name: "web", baseBranch: "main", verified: false, openPullRequests: 0, ci: null, live: null },
    ]);
  });

  test("the summaries have no detail: read as detail they show no runs and no pull requests (an older server)", () => {
    // The defect: the summaries were typed as detail, and the views threw on `runs` and `pullRequests`.
    expect(() => agentRunsView(summaries as unknown as DispatchDetail[], {}, FIXTURE_NOW)).toThrow();
    const older = summaries.map(withDetailFields);
    expect(agentRunsView(older, {}, FIXTURE_NOW)).toEqual([]);
    expect(pullRequestsView(older, {})).toEqual([]);
    expect(repoHealthView([{ repo: "acme/api", baseBranch: null, defaultBranch: "main", verified: true, position: 0 }] as unknown as ProjectRepo[], older))
      .toMatchObject([{ openPullRequests: 0 }]);
    // The detail of a newer server goes through unchanged.
    expect(details.map(withDetailFields)).toEqual(details);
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
      "workItems(p1)", "leadThreads(p1,all)", "dispatchDetails(p1)", "dispatchDetails(p1)", "needsYou()", "repositories(p1)", "dispatchDetails(p1)",
      "projectMemory(p1)", "workHistory(p1,7)", "completedByAgent(p1,7,day)",
    ]);
  });
});

describe("the dispatch detail from the server", () => {
  const auth: Auth = {
    mode: "dev", signedIn: true, sandApiUrl: null, sandWebUrl: null, sandSessionConfigured: false,
    token: async () => "dev:test", silentSandToken: async () => null, sandToken: async () => null,
    connectSand: async () => {}, start: async () => {}, signOut: () => {},
  };
  const withServer = async (answer: unknown, work: (api: OrchestraApi, urls: string[]) => Promise<void>) => {
    const originalFetch = globalThis.fetch;
    const urls: string[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      urls.push(typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url);
      return Response.json(answer);
    }) as typeof fetch;
    try {
      await work(new OrchestraApi(auth, () => {}), urls);
    } finally {
      globalThis.fetch = originalFetch;
    }
  };

  test("a server with ?detail=1 gives the runs, the open requests and the pull requests", async () => {
    await withServer(fixture.detail, async (api, urls) => {
      expect(await api.dispatchDetails("p 1")).toEqual(details);
      expect(urls).toEqual(["/v1/projects/p%201/dispatches?detail=1&limit=50"]);
    });
  });

  test("an older server answers with the summaries: the In flight panel shows its empty text", async () => {
    await withServer(fixture.summaries, async (api) => {
      const older = await api.dispatchDetails("p1");
      expect(older.map((dispatch) => [dispatch.title, dispatch.runs, dispatch.openRequests, dispatch.pullRequests])).toEqual([
        ["Fix the login page", [], [], []], ["Add the export button", [], [], []],
      ]);
      const source = canvasQuerySource("agentRuns", {}, { api, projectId: "p1", meId: null, now: () => FIXTURE_NOW });
      expect(source.view(await source.options.queryFn())).toEqual([]);
    });
  });

  test("the summary list is typed and read as summaries", async () => {
    await withServer(fixture.summaries, async (api, urls) => {
      const list = await api.dispatches("p1");
      expect(list).toEqual(summaries);
      expect(urls).toEqual(["/v1/projects/p1/dispatches"]);
      for (const dispatch of list) expect("runs" in dispatch).toBe(false);
    });
  });
});

describe("the host side of a canvas query", () => {
  /** Watches a source until the first result reaches the frame; no timer: the promise resolves on the push. */
  const firstResult = (source: CanvasQuerySource) => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const reports: string[] = [];
    const { promise, resolve } = Promise.withResolvers<QueryResult>();
    const stop = observeCanvasQuery(client, source, resolve, describeError, (message) => reports.push(message));
    return promise.then((result) => {
      stop();
      client.clear();
      return { result, reports };
    });
  };

  test("a view that throws pushes an error and reports it, so the panel does not stay on Loading", async () => {
    // The data of the defect: the summaries, read by the In flight view.
    const { result, reports } = await firstResult({
      options: { queryKey: ["test", "throws"], queryFn: async () => summaries },
      view: (data) => agentRunsView(data as DispatchDetail[], {}, FIXTURE_NOW),
    });
    expect(result.ok).toBe(false);
    expect(!result.ok && result.error).toStartWith("the data of the query could not be read: ");
    expect(reports).toEqual([!result.ok ? result.error : ""]);
  });

  test("a view that reads its data pushes the data; a failed query pushes its error", async () => {
    const good = await firstResult({
      options: { queryKey: ["test", "good"], queryFn: async () => details },
      view: (data) => agentRunsView(data as DispatchDetail[], { state: "running" }, FIXTURE_NOW),
    });
    expect(good.result).toMatchObject({ ok: true, data: [{ title: "Add the export button", waiting: 1 }] });
    expect(good.reports).toEqual([]);
    const failed = await firstResult({
      options: { queryKey: ["test", "failed"], queryFn: async () => { throw new Error("the service did not answer"); } },
      view: (data) => data,
    });
    expect(failed.result).toEqual({ ok: false, error: "the service did not answer" });
    expect(failed.reports).toEqual([]);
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
