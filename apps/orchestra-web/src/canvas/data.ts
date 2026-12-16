/**
 * The queries of a canvas, run by the host with the API client of the person who looks at the page (so with their
 * rights), always in the project of the page. Most reuse the queries and the cache of the other pages (TanStack
 * Query): a canvas costs no extra request when the board or the threads were open. Each result is plain JSON, made
 * by a pure function here, so that the tests check it without a browser.
 */
import type {
  CanvasQueryName,
  DispatchDetail,
  LeadThread,
  NeedsYouCard,
  ProjectMemoryList,
  ProjectRepo,
  WorkItem,
} from "@orchestra/orchestra-contract";
import { QueryObserver, type QueryClient, type QueryKey } from "@tanstack/react-query";
import type { OrchestraApi } from "../api.ts";
import type { QueryResult } from "./bridge-host.ts";
import { keys } from "../query-keys.ts";
import { dispatchDetailsQuery, memoryQuery, needsYouQuery, threadsQuery, workBoardQuery } from "../queries.ts";

type Params = Record<string, unknown>;
const DAY = 86_400_000;

// ---------------------------------------------------------------- the views (pure)

export function workItemsView(items: readonly WorkItem[], params: Params): unknown[] {
  const states = params.state === undefined ? null : new Set(Array.isArray(params.state) ? params.state : [params.state]);
  const search = typeof params.search === "string" ? params.search.trim().toLowerCase() : "";
  return items
    .filter((item) => (states ? states.has(item.state) : true) && (search ? item.title.toLowerCase().includes(search) : true))
    .slice(0, Number(params.limit ?? 50))
    .map((item) => ({
      id: item.id, title: item.title, state: item.state, priority: item.priority, createdAt: item.createdAt, updatedAt: item.updatedAt,
      claimed: item.claimHolder !== null, returns: item.returns, dependencies: item.dependencyCount,
      submittedAt: item.submission?.submittedAt ?? null,
      pullRequests: (item.submission?.pullRequests ?? []).map((pr) => ({ url: pr.url, repository: pr.repository, number: pr.number })),
    }));
}

export function threadsView(threads: readonly LeadThread[], params: Params, meId: string | null): unknown[] {
  return threads
    .filter((thread) => (params.who === "all" ? true : thread.ownerUserId === meId))
    .filter((thread) => (params.state === "all" ? true : params.state === "archived" ? thread.state === "archived" : thread.state !== "archived"))
    .sort((a, b) => b.lastActivityAt.localeCompare(a.lastActivityAt))
    .slice(0, Number(params.limit ?? 20))
    .map((thread) => ({
      id: thread.id, title: thread.title, state: thread.state, visibility: thread.visibility, kind: thread.kind === "quick" ? "Quick" : "Work", threadKind: thread.kind,
      owner: thread.ownerName, mine: thread.ownerUserId === meId, workItemId: thread.workItemId,
      createdAt: thread.createdAt, lastActivityAt: thread.lastActivityAt,
      waiting: thread.openRequests.length + thread.children.filter((child) => child.state === "proposed").length,
      children: thread.children.length,
      running: thread.children.filter((child) => child.state === "running").length,
    }));
}

export function agentRunsView(dispatches: readonly DispatchDetail[], params: Params, now: number): unknown[] {
  const since = now - Number(params.days ?? 14) * DAY;
  const runs = dispatches.flatMap((dispatch) => dispatch.runs.map((run) => ({
    dispatchId: dispatch.id, itemId: dispatch.itemId, title: dispatch.title, dispatchState: dispatch.state, try: run.try,
    sessionId: run.sessionId, startedAt: run.startedAt, endedAt: run.endedAt, endCode: run.endCode, running: run.endedAt === null,
    waiting: dispatch.openRequests.length,
  })));
  return runs
    .filter((run) => run.running || Date.parse(run.endedAt ?? run.startedAt) >= since)
    .filter((run) => (params.state === "running" ? run.running : params.state === "ended" ? !run.running : true))
    .sort((a, b) => b.startedAt.localeCompare(a.startedAt))
    .slice(0, Number(params.limit ?? 50));
}

/** The pull requests that agent sessions opened, newest dispatch first (Orchestra does not know if one was merged). */
export function pullRequestsView(dispatches: readonly DispatchDetail[], params: Params): unknown[] {
  const seen = new Set<string>();
  const rows: unknown[] = [];
  for (const dispatch of [...dispatches].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))) {
    for (const pr of dispatch.pullRequests) {
      if (seen.has(pr.url)) continue;
      seen.add(pr.url);
      rows.push({
        url: pr.url, repository: pr.repository, repositoryName: pr.repository.slice(pr.repository.lastIndexOf("/") + 1), number: pr.number, draft: pr.draft, head: pr.head, base: pr.base,
        itemId: dispatch.itemId, title: dispatch.title, active: dispatch.state !== "settled", updatedAt: dispatch.updatedAt,
      });
    }
  }
  return rows.slice(0, Number(params.limit ?? 50));
}

export function inboxView(cards: readonly NeedsYouCard[], projectId: string): unknown[] {
  return cards
    .filter((card) => card.projectId === projectId)
    .map((card) => ({ kind: card.kind, itemId: card.itemId, title: card.title, since: card.since, reason: "reason" in card ? card.reason : null }));
}

/**
 * The repositories of the project with what Orchestra knows of them: the base branch, whether the service could reach
 * it, and the pull requests of the active agent work. CI and deploy state are not known to Orchestra (null): a later
 * query can read them from the Git host.
 */
export function repoHealthView(repos: readonly ProjectRepo[], dispatches: readonly DispatchDetail[]): unknown[] {
  return [...repos].sort((a, b) => a.position - b.position).map((repo) => {
    const open = new Set<string>();
    for (const dispatch of dispatches) {
      if (dispatch.state === "settled") continue;
      for (const pr of dispatch.pullRequests) if (pr.repository.toLowerCase() === repo.repo.toLowerCase()) open.add(pr.url);
    }
    return { repo: repo.repo, name: repo.repo.split("/").pop() ?? repo.repo, baseBranch: repo.baseBranch ?? repo.defaultBranch, verified: repo.verified, openPullRequests: open.size, ci: null, live: null };
  });
}

export function memoryNotesView(list: ProjectMemoryList, params: Params): unknown[] {
  return list.items.slice(0, Number(params.limit ?? 10)).map((entry) => ({ id: entry.id, text: entry.text, author: entry.author, createdAt: entry.createdAt }));
}

// ---------------------------------------------------------------- the sources (TanStack Query)

export interface CanvasQuerySource {
  /** The query to watch (its key is shared with the other pages when it is the same data). */
  options: { queryKey: QueryKey; queryFn: () => Promise<unknown>; refetchInterval?: number | false };
  /** The JSON that the frame gets. */
  view: (data: unknown) => unknown;
}

export interface CanvasQueryContext {
  api: OrchestraApi;
  projectId: string;
  meId: string | null;
  now: () => number;
}

/** The source of a query; the bridge checked the name and the parameters (`CANVAS_QUERY_PARAMS`) before. */
export function canvasQuerySource(name: CanvasQueryName, params: Params, context: CanvasQueryContext): CanvasQuerySource {
  const { api, projectId } = context;
  const as = <T,>(options: { queryKey: QueryKey; queryFn?: unknown; refetchInterval?: unknown }, view: (data: T) => unknown): CanvasQuerySource => ({
    options: options as CanvasQuerySource["options"],
    view: (data) => view(data as T),
  });
  switch (name) {
    case "workItems": return as<WorkItem[]>(workBoardQuery(api, projectId), (items) => workItemsView(items, params));
    case "threads": return as<LeadThread[]>(threadsQuery(api, projectId), (threads) => threadsView(threads, params, context.meId));
    // The detail of the open and recent dispatches (`?detail=1`): the summaries of `submissionsQuery` have no runs and
    // no pull requests.
    case "agentRuns": return as<DispatchDetail[]>(dispatchDetailsQuery(api, projectId), (dispatches) => agentRunsView(dispatches, params, context.now()));
    case "pullRequests": return as<DispatchDetail[]>(dispatchDetailsQuery(api, projectId), (dispatches) => pullRequestsView(dispatches, params));
    case "inbox": return as<NeedsYouCard[]>(needsYouQuery(api), (cards) => inboxView(cards, projectId));
    case "memoryNotes": return as<ProjectMemoryList>(memoryQuery(api, projectId), (list) => memoryNotesView(list, params));
    case "repoHealth":
      return {
        options: {
          queryKey: ["work", projectId, "repo-health"],
          queryFn: async () => {
            const [repos, dispatches] = await Promise.all([api.repositories(projectId), api.dispatchDetails(projectId)]);
            return repoHealthView(repos, dispatches);
          },
          refetchInterval: 60_000,
        },
        view: (data) => data,
      };
    case "workItemHistory": {
      const days = Number(params.days ?? 42);
      return { options: { queryKey: keys.workHistory(projectId, days), queryFn: () => api.workHistory(projectId, days) }, view: (data) => data };
    }
    case "metrics.completedByAgent": {
      const days = Number(params.days ?? 42);
      const bucket = params.bucket === "day" ? "day" : "week";
      return {
        options: { queryKey: keys.completedByAgent(projectId, days, bucket), queryFn: () => api.completedByAgent(projectId, days, bucket) },
        view: (data) => data,
      };
    }
  }
}

// ---------------------------------------------------------------- the host side of a query

/**
 * Watches the query of a source and pushes each result to the frame: the view of the data, or the error of the query.
 * A view that throws (data in a shape it does not expect) pushes an error too and reports it with `report`, so that a
 * panel never waits on "Loading..." for a result that never comes. Returns the unsubscribe function.
 */
export function observeCanvasQuery(
  client: QueryClient,
  source: CanvasQuerySource,
  push: (result: QueryResult) => void,
  describe: (error: unknown) => string,
  report: (message: string) => void,
): () => void {
  const observer = new QueryObserver(client, source.options);
  const send = (result: { data: unknown; error: unknown }) => {
    if (result.data !== undefined) {
      let data: unknown;
      try {
        data = source.view(result.data);
      } catch (error) {
        const message = `the data of the query could not be read: ${describe(error)}`;
        report(message);
        push({ ok: false, error: message });
        return;
      }
      push({ ok: true, data });
    } else if (result.error) push({ ok: false, error: describe(result.error) });
  };
  send(observer.getCurrentResult());
  return observer.subscribe(send);
}
