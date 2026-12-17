// The query keys of the TanStack Query cache: one builder for each resource. A key starts with its resource, so that
// `invalidateQueries({ queryKey: keys.workAll(projectId) })` reaches every query of that resource and project, and the
// persistence filter (cache.ts, `shouldPersistQuery`) can allow a resource by its first part.

export type ProjectListState = "active" | "archived" | "all";

export const keys = {
  /** `GET /v1/me`. */
  me: () => ["me"] as const,
  /** Every project list. */
  allProjects: () => ["projects"] as const,
  /** `GET /v1/projects?state=`. */
  projects: (state: ProjectListState = "active") => ["projects", state] as const,
  /** Everything of one project: its record, members and repositories. */
  projectAll: (projectId: string) => ["project", projectId] as const,
  /** `GET /v1/projects/{id}`. */
  project: (projectId: string) => ["project", projectId, "detail"] as const,
  /** `GET /v1/projects/{id}/members`. */
  members: (projectId: string) => ["project", projectId, "members"] as const,
  /** `GET /v1/projects/{id}/repos`. */
  repos: (projectId: string) => ["project", projectId, "repos"] as const,
  /** `GET /v1/projects/{id}/repos/available`: the person's Git repositories that the project may add. */
  availableRepos: (projectId: string) => ["project", projectId, "repos-available"] as const,
  /** Every chat list. */
  allThreads: () => ["threads"] as const,
  /** `GET /v1/projects/{id}/lead/threads?owner=all`: the chats (lead threads) of one project. */
  threads: (projectId: string) => ["threads", projectId] as const,
  /** Everything of one chat: its record and its transcript. */
  threadAll: (threadId: string) => ["thread", threadId] as const,
  /** `GET /v1/lead/threads/{id}`: the chat with its child sessions (delegations). */
  thread: (threadId: string) => ["thread", threadId, "detail"] as const,
  /** `GET /v1/lead/threads/{id}/transcript?after=`: the items and the cursor; each read adds the items after it. */
  threadTranscript: (threadId: string) => ["thread", threadId, "transcript"] as const,
  /** `GET /v1/lead/delegations/{id}/transcript?after=`: a child session's items and cursor. */
  delegationTranscript: (delegationId: string) => ["delegation", delegationId, "transcript"] as const,
  /** Everything of the work of one project: the board, the dispatches, the items. */
  workAll: (projectId: string) => ["work", projectId] as const,
  /** `GET /v1/projects/{id}/work`: the work board. */
  workBoard: (projectId: string) => ["work", projectId, "items"] as const,
  /** `GET /v1/projects/{id}/labels`; null on an older service. */
  workLabels: (projectId: string) => ["work", projectId, "labels"] as const,
  /** `GET /v1/projects/{id}/dispatches`: the dispatch summaries of the work items (no runs, no pull requests). */
  submissions: (projectId: string) => ["work", projectId, "dispatches"] as const,
  /** `GET /v1/projects/{id}/dispatches?detail=1`: the open and recent dispatches with runs and pull requests (Overview canvases). */
  dispatchDetails: (projectId: string) => ["work", projectId, "dispatch-details"] as const,
  /** `GET /v1/projects/{id}/work-history?days=`: the state changes of the work items (Overview canvases). */
  workHistory: (projectId: string, days: number) => ["work", projectId, "history", days] as const,
  /** `GET /v1/projects/{id}/metrics/completed-by-agent?days=&bucket=` (Overview canvases). */
  completedByAgent: (projectId: string, days: number, bucket: "day" | "week") => ["work", projectId, "completed-by-agent", days, bucket] as const,
  /** `GET /v1/projects/{id}/canvases`: the person's canvases, the templates and the choice. */
  canvases: (projectId: string) => ["canvases", projectId] as const,
  /** `GET /v1/projects/{id}/canvases/{cid}/state`. */
  canvasState: (projectId: string, canvasId: string) => ["canvases", projectId, "state", canvasId] as const,
  /** `GET /v1/projects/{id}/canvases/{cid}/proposals`: the lead's proposals for a personal canvas. */
  canvasProposals: (projectId: string, canvasId: string) => ["canvases", projectId, "proposals", canvasId] as const,
  /** `GET /v1/projects/{id}/sessions/links`. */
  sessionLinks: (projectId: string) => ["work", projectId, "session-links"] as const,
  /** Everything of one work item. */
  workItemAll: (projectId: string, itemId: string) => ["work", projectId, "item", itemId] as const,
  /** `GET /v1/projects/{id}/work/{itemId}`. */
  workItem: (projectId: string, itemId: string) => ["work", projectId, "item", itemId, "detail"] as const,
  /** `GET /v1/projects/{id}/work/{itemId}/comments`. */
  workComments: (projectId: string, itemId: string) => ["work", projectId, "item", itemId, "comments"] as const,
  /** `GET /v1/projects/{id}/work/{itemId}/dispatch`: the item's session (a dispatch), or none. */
  itemDispatch: (projectId: string, itemId: string) => ["work", projectId, "item", itemId, "dispatch"] as const,
  /** `GET /v1/projects/{id}/work/{itemId}/sessions`. */
  workSessions: (projectId: string, itemId: string) => ["work", projectId, "item", itemId, "sessions"] as const,
  /** Every Sand session list. */
  allSessions: () => ["sessions"] as const,
  /** The person's Sand sessions of one project (status and attention of each). The live stream writes here too. */
  sessions: (projectId: string) => ["sessions", projectId] as const,
  /** One Sand session's snapshot (items, requests, queue, `lastSeq`); the live stream writes each event here. */
  session: (sessionId: string) => ["session", sessionId] as const,
  /** `GET /v1/projects/{id}/memory`: the pages read so far and the cursor of the next older page. */
  memory: (projectId: string) => ["memory", projectId] as const,
  /** Every setting of one project. */
  settingsAll: (projectId: string) => ["settings", projectId] as const,
  /** `GET /v1/projects/{id}/lead`: the person's lead of the project (auto start, model, limits). */
  leadSettings: (projectId: string) => ["settings", projectId, "lead"] as const,
  /** `GET /v1/projects/{id}/agent`: the team agent of the project and the agents that name its key. */
  projectAgent: (projectId: string) => ["settings", projectId, "agent"] as const,
  /** `GET /v1/projects/{id}/settings/dispatch`. */
  dispatchSettings: (projectId: string) => ["settings", projectId, "dispatch"] as const,
  /** `GET /v1/me/preferences`: the person's preferences (the defaults and the values per project). */
  preferences: () => ["preferences"] as const,
  /** `GET /v1/needs-you`. */
  needsYou: () => ["needs-you"] as const,
  /** `GET /v1/updates`: the Updates of the Inbox. */
  updates: () => ["updates"] as const,
  /** The model choices of a Sand harness. */
  models: (harness: string) => ["models", harness] as const,
  /** Whether the person has a Sand sign-in. Never persisted: it is about the sign-in, not data. */
  sandStatus: () => ["sand-status"] as const,
  /** Whether a Sand token can be had (the live session panels). Never persisted; the token itself is never cached. */
  sandSignIn: () => ["sand-sign-in"] as const,
  /** The Sand part of the settings page: a silent sign-in, and the connection. Never persisted. */
  sandSettings: () => ["sand-settings"] as const,
};

/** The first parts of the keys that the cache may keep in IndexedDB (cache.ts, `shouldPersistQuery`). */
export const PERSISTED_RESOURCES: ReadonlySet<string> = new Set([
  "me",
  "projects",
  "project",
  "threads",
  "thread",
  "delegation",
  "work",
  "sessions",
  "session",
  "memory",
  "settings",
  "needs-you",
  "updates",
  "models",
  "preferences",
  "canvases",
]);

/** The IndexedDB key of one person's cache: each person has their own. */
export function persistKey(person: string): string {
  return `orchestra.query.${person}`;
}

/** The buster of the persisted cache: a new app version or another person throws the stored cache away. */
export function cacheBuster(appVersion: string, person: string): string {
  return `${appVersion}:${person}`;
}
