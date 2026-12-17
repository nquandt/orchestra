// The API of orchestra-control. Entra's shared PKCE setup lives in @orchestra/ui-session.
import { HttpApi } from "@orchestra/client-core/http.ts";
import type { EntraSignIn } from "@orchestra/client-core/signin.ts";
import { namespacedStorage, setupEntraSession } from "@orchestra/ui-session/lib/entra-session.ts";
import type { ApprovalMode, ModelChoices, RequestDecision, SessionSnapshot, SessionSummary, StreamEvent } from "@orchestra/client-core/types.ts";
import { DevSand } from "./dev-sand.ts";
import { isMissingRoute } from "./canvas/proposal-model.ts";

import {
  createProjectSessionInput,
  DEV_TOKEN_PREFIX,
  type ApiError,
  DISPATCH_DETAIL_LIMIT,
  type Dispatch,
  type DispatchDetail,
  type DispatchItemResult,
  type DispatchList,
  type DispatchSettings,
  type DispatchSettingsBody,
  type Me,
  type Member,
  type MemberList,
  type PreferenceDocument,
  type Project,
  type SetPreferencesBody,
  type TrackingMode,
  type ProjectList,
  type ProjectRepo,
  type ProjectRepoList,
  type Role,
  type WebConfig,
  type NeedsYouCard,
  type InboxUpdate,
  type WorkItem,
  type WorkLabel,
  type CreateWorkLabelBody,
  type UpdateWorkLabelBody,
  type UpdateWorkItemBody,
  type WorkItemDetail,
  type WorkState,
  type AvailableProjectRepoList,
  type SessionWorkLink,
  type WorkCommentList,
  type WorkComment,
  type PersonWorkCommentBody,
  type RecordWorkItemBody,
  type ProjectMemoryList,
  type Lead,
  type LeadDelegation,
  type LeadDelegationDetail,
  type LeadSettingsBody,
  type ProjectAgentState,
  type LeadThread,
  type LeadThreadCreateBody,
  type LeadThreadVisibilityBody,
  type LeadThreadListQuery,
  type LeadTranscript,
  type Canvas,
  type CanvasChoiceBody,
  type CanvasDocument,
  type CanvasLeadAskResult,
  type CanvasList,
  type CanvasProposal,
  type CanvasProposalList,
  type CanvasState,
  type CanvasSummary,
  type CanvasVersionDetail,
  type CanvasVersionList,
  type CompletedByAgent,
  type WorkHistory,
} from "@orchestra/orchestra-contract";

const DEV_USER = "orchestra.dev.user";

export class ApiFailure extends Error {
  constructor(readonly status: number, readonly code: string, message: string) {
    super(message);
  }
}

export interface Auth {
  readonly mode: "dev" | "entra";
  readonly signedIn: boolean;
  readonly sandApiUrl: string | null;
  readonly sandWebUrl: string | null;
  readonly sandSessionConfigured: boolean;
  token(): Promise<string | null>;
  silentSandToken(): Promise<string | null>;
  sandToken(): Promise<string | null>;
  connectSand(): Promise<void>;
  /** Entra: goes to the sign-in page. Dev: signs in as `userId`. */
  start(userId?: string): Promise<void>;
  signOut(): void;
}

class DevSignIn implements Auth {
  readonly mode = "dev" as const;
  readonly sandApiUrl: string | null;
  readonly sandWebUrl: string | null;
  readonly sandSessionConfigured = false;
  constructor(sand: WebConfig["sand"]) {
    this.sandApiUrl = sand?.apiUrl ?? null;
    this.sandWebUrl = sand?.webUrl ?? null;
  }
  private user(): string | null {
    try {
      return sessionStorage.getItem(DEV_USER);
    } catch {
      return null;
    }
  }
  get signedIn() {
    return this.user() !== null;
  }
  async token() {
    const user = this.user();
    return user ? DEV_TOKEN_PREFIX + user : null;
  }
  async silentSandToken() {
    return null;
  }
  async sandToken() {
    return this.silentSandToken();
  }
  async connectSand() {
    throw new Error("Sand sign-in is unavailable in dev mode.");
  }
  async start(userId?: string) {
    if (userId) sessionStorage.setItem(DEV_USER, userId.trim());
  }
  signOut() {
    sessionStorage.removeItem(DEV_USER);
  }
}

export class EntraAuth implements Auth {
  readonly mode = "entra" as const;
  readonly sandApiUrl: string | null;
  readonly sandWebUrl: string | null;
  readonly sandSessionConfigured: boolean;
  private readonly sandUserScope: string | null;

  constructor(private readonly entra: EntraSignIn, private readonly sandSignIn: EntraSignIn | null, sand: WebConfig["sand"]) {
    this.sandApiUrl = sand?.apiUrl ?? null;
    this.sandWebUrl = sand?.webUrl ?? null;
    this.sandSessionConfigured = sandSignIn !== null;
    this.sandUserScope = sandSignIn ? sand?.userScope ?? null : null;
  }

  get signedIn() {
    return this.entra.signedIn;
  }

  token() {
    return this.entra.token();
  }

  async silentSandToken() {
    return this.sandUserScope ? await this.entra.tokenFor(this.sandUserScope) ?? null : null;
  }

  async sandToken() {
    return await this.silentSandToken() ?? this.sandSignIn?.token() ?? null;
  }

  async connectSand() {
    if (!this.sandSignIn) throw new Error("Sand web sign-in is not configured.");
    await this.sandSignIn.start();
  }

  async start() {
    await this.entra.start();
  }

  signOut() {
    const storage = namespacedStorage(localStorage, "orchestra.sand.");
    storage.removeItem("sand.web.sign");
    storage.removeItem("sand.web.pkce");
    storage.removeItem("sand.web.restart");
    this.entra.signOut();
  }
}

/**
 * Whose query cache this is (query-client.ts), known without a request: the dev user, or the object ID of the Entra
 * account in the token's claims. Null: no sign-in, or a token that names no one; the cache then stays in memory.
 */
export async function cachePerson(auth: Auth): Promise<string | null> {
  const token = await auth.token().catch(() => null);
  if (!token) return null;
  if (auth.mode === "dev") return token.startsWith(DEV_TOKEN_PREFIX) ? `dev:${token.slice(DEV_TOKEN_PREFIX.length)}` : null;
  return personFromJwt(token);
}

/** The `oid` (else `sub`) claim of a JWT, as `entra:<id>`. The claims are read only, not checked: the server checks. */
export function personFromJwt(token: string): string | null {
  const payload = token.split(".")[1];
  if (!payload) return null;
  try {
    const claims = JSON.parse(atob(payload.replace(/-/g, "+").replace(/_/g, "/"))) as { oid?: unknown; sub?: unknown };
    const id = typeof claims.oid === "string" ? claims.oid : typeof claims.sub === "string" ? claims.sub : null;
    return id ? `entra:${id}` : null;
  } catch {
    return null;
  }
}

/** Reads the service config and completes the Entra redirect for the resource that initiated it. */
export async function loadAuth(): Promise<Auth> {
  const answer = await fetch("/v1/config");
  if (!answer.ok) throw new Error(`The service did not give its settings: GET /v1/config answered ${answer.status}.`);
  const config = (await answer.json()) as WebConfig;
  if (config.auth.mode === "dev") return new DevSignIn(config.sand);
  const env = {
    fetch: (url: string, init: RequestInit) => fetch(url, init),
    navigate: (url: string) => location.assign(url),
    redirectUri: location.origin + import.meta.env.BASE_URL,
  };
  const sand = config.sand?.apiUrl && config.sand.userScope
    ? {
        config: { tenantId: config.auth.tenantId, clientId: config.auth.clientId, scope: config.sand.userScope },
        storage: namespacedStorage(localStorage, "orchestra.sand."),
      }
    : undefined;
  const { primary, secondary } = await setupEntraSession({
    primary: { config: config.auth, storage: localStorage },
    secondary: sand,
    env,
    search: location.search,
    cleanUrl: location.pathname + location.hash,
    replaceUrl: (url) => history.replaceState(null, "", url),
  });
  return new EntraAuth(primary, secondary, config.sand);
}

/**
 * A dispatch of `GET .../dispatches?detail=1` with its detail fields; an older server leaves them out (it answers with
 * the summaries), and then the dispatch has no runs, no open requests and no pull requests.
 */
export function withDetailFields(dispatch: Dispatch & Partial<Pick<DispatchDetail, "runs" | "openRequests" | "pullRequests">>): DispatchDetail {
  return {
    ...dispatch,
    runs: Array.isArray(dispatch.runs) ? dispatch.runs : [],
    openRequests: Array.isArray(dispatch.openRequests) ? dispatch.openRequests : [],
    pullRequests: Array.isArray(dispatch.pullRequests) ? dispatch.pullRequests : [],
  };
}

export class OrchestraApi {
  private readonly sandApi: HttpApi | null;
  private readonly devSand: DevSand | null;
  private demoProjectPromise: Promise<Project> | null = null;
  constructor(private readonly auth: Auth, private readonly onSignedOut: () => void) {
    this.sandApi = auth.sandApiUrl ? new HttpApi({ baseUrl: auth.sandApiUrl, token: () => auth.sandToken() }) : null;
    this.devSand = auth.mode === "dev" ? new DevSand() : null;
  }
  get dispatchEnabled() {
    return this.auth.sandApiUrl !== null;
  }
  get sandSessionConfigured() {
    return this.devSand !== null || this.auth.sandSessionConfigured;
  }
  get sandConsoleUrl(): string | null {
    const url = this.auth.sandWebUrl;
    return url ? `${url.replace(/\/+$/, "")}/app/` : null;
  }

  private async call<T>(method: string, path: string, body?: unknown): Promise<T> {
    const token = await this.auth.token();
    if (!token) {
      this.onSignedOut();
      throw new ApiFailure(401, "unauthorized", "Sign in again.");
    }
    const headers: Record<string, string> = { authorization: `Bearer ${token}` };
    if (body !== undefined) headers["content-type"] = "application/json";
    const response = await fetch(path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    if (response.status === 401) this.onSignedOut();
    if (response.status === 204) return undefined as T;
    const value = (await response.json().catch(() => null)) as T | ApiError | null;
    if (!response.ok) {
      const error = (value as ApiError | null)?.error;
      throw new ApiFailure(response.status, error?.code ?? "internal", error?.message ?? `The service answered ${response.status}.`);
    }
    return value as T;
  }

  me = () => this.call<Me>("GET", "/v1/me");
  projects = async (state: "active" | "archived" | "all" = "active") => {
    const projects = (await this.call<ProjectList>("GET", `/v1/projects?state=${state}`)).items;
    if (!this.devSand || state !== "active") return projects;
    const demo = projects.find((project) => project.name === "Orchestra demo");
    if (demo) {
      this.devSand.setProject(demo.id);
      return projects;
    }
    if (projects.length > 0) return projects;
    this.demoProjectPromise ??= this.call<Project>("POST", "/v1/projects", { name: "Orchestra demo", clientProjectId: "orchestra-dev-demo-project" });
    try {
      const seeded = await this.demoProjectPromise;
      this.devSand.setProject(seeded.id);
      return [seeded];
    } catch (error) {
      this.demoProjectPromise = null;
      throw error;
    }
  };
  /** `key`: the key of the new project; absent, the server derives it from the name. */
  createProject = (name: string, key?: string) =>
    this.call<Project>("POST", "/v1/projects", { name, ...(key ? { key } : {}), clientProjectId: crypto.randomUUID() });
  project = (id: string) => this.call<Project>("GET", `/v1/projects/${encodeURIComponent(id)}`);
  rename = (id: string, name: string) => this.call<Project>("PATCH", `/v1/projects/${encodeURIComponent(id)}`, { name });
  archive = (id: string) => this.call<Project>("POST", `/v1/projects/${encodeURIComponent(id)}/archive`, { reason: "owner_request" });
  setTrackingMode = (id: string, trackingMode: TrackingMode) =>
    this.call<Project>("PUT", `/v1/projects/${encodeURIComponent(id)}/settings/tracking-mode`, { trackingMode });
  /** The person's preferences: the defaults and the values per project. */
  preferences = () => this.call<PreferenceDocument>("GET", "/v1/me/preferences");
  setPreferences = (body: SetPreferencesBody) => this.call<PreferenceDocument>("PUT", "/v1/me/preferences", body);
  members = (id: string) => this.call<MemberList>("GET", `/v1/projects/${encodeURIComponent(id)}/members`).then((r) => r.items);
  setMember = (id: string, ref: string, role: Role) =>
    this.call<Member>("PUT", `/v1/projects/${encodeURIComponent(id)}/members/${encodeURIComponent(ref)}`, { role });
  removeMember = (id: string, ref: string) =>
    this.call<void>("DELETE", `/v1/projects/${encodeURIComponent(id)}/members/${encodeURIComponent(ref)}`);
  repositories = (projectId: string) =>
    this.call<ProjectRepoList>("GET", `/v1/projects/${encodeURIComponent(projectId)}/repos`).then((r) => r.items);
  availableRepositories = (projectId: string) =>
    this.call<AvailableProjectRepoList>("GET", `/v1/projects/${encodeURIComponent(projectId)}/repos/available`);
  addRepository = (projectId: string, repo: string, baseBranch?: string) =>
    this.call<ProjectRepo>("POST", `/v1/projects/${encodeURIComponent(projectId)}/repos`, {
      repo,
      ...(baseBranch ? { baseBranch } : {}),
    });
  removeRepository = (projectId: string, repo: string) =>
    this.call<void>("DELETE", `/v1/projects/${encodeURIComponent(projectId)}/repos/${encodeURIComponent(repo)}`);
  workItems = (projectId: string, state?: WorkState) => {
    const query = state ? `?state=${encodeURIComponent(state)}` : "";
    return this.call<{ items: WorkItem[] }>("GET", `/v1/projects/${encodeURIComponent(projectId)}/work${query}`).then((r) => r.items);
  };
  /** null means the server predates the additive label routes. */
  workLabels = async (projectId: string): Promise<WorkLabel[] | null> => {
    try {
      return (await this.call<{ items: WorkLabel[] }>("GET", `/v1/projects/${encodeURIComponent(projectId)}/labels`)).items;
    } catch (error) {
      if (isMissingRoute(error)) return null;
      throw error;
    }
  };
  createWorkLabel = (projectId: string, input: CreateWorkLabelBody) =>
    this.call<WorkLabel>("POST", `/v1/projects/${encodeURIComponent(projectId)}/labels`, input);
  updateWorkLabel = (projectId: string, labelId: string, input: UpdateWorkLabelBody) =>
    this.call<WorkLabel>("PATCH", `/v1/projects/${encodeURIComponent(projectId)}/labels/${encodeURIComponent(labelId)}`, input);
  deleteWorkLabel = (projectId: string, labelId: string) =>
    this.call<void>("DELETE", `/v1/projects/${encodeURIComponent(projectId)}/labels/${encodeURIComponent(labelId)}`);
  lead = (projectId: string) => this.call<Lead>("GET", `/v1/projects/${encodeURIComponent(projectId)}/lead`);
  leadThreads = (projectId: string, owner: LeadThreadListQuery["owner"] = "all") =>
    this.call<{ items: LeadThread[] }>("GET", `/v1/projects/${encodeURIComponent(projectId)}/lead/threads?owner=${owner}`).then((r) => r.items);
  createLeadThread = (projectId: string, input: LeadThreadCreateBody) =>
    this.call<LeadThread>("POST", `/v1/projects/${encodeURIComponent(projectId)}/lead/threads`, input);
  /** The team agent of the project (Agent Plane): `GET`, `PUT` (owner), `DELETE` (owner). */
  projectAgent = (projectId: string) => this.call<ProjectAgentState>("GET", `/v1/projects/${encodeURIComponent(projectId)}/agent`);
  setProjectAgent = (projectId: string, agentId: string) =>
    this.call<ProjectAgentState>("PUT", `/v1/projects/${encodeURIComponent(projectId)}/agent`, { agentId });
  removeProjectAgent = (projectId: string) => this.call<ProjectAgentState>("DELETE", `/v1/projects/${encodeURIComponent(projectId)}/agent`);
  saveLeadSettings = (projectId: string, settings: LeadSettingsBody) =>
    this.call<Lead>("PUT", `/v1/projects/${encodeURIComponent(projectId)}/lead/settings`, settings);
  leadTranscript = (threadId: string, after = 0) =>
    this.call<LeadTranscript>("GET", `/v1/lead/threads/${encodeURIComponent(threadId)}/transcript?after=${after}`);
  delegationTranscript = (delegationId: string, after = 0) =>
    this.call<LeadTranscript>("GET", `/v1/lead/delegations/${encodeURIComponent(delegationId)}/transcript?after=${after}`);
  archiveLeadThread = (threadId: string) =>
    this.call<LeadThread>("POST", `/v1/lead/threads/${encodeURIComponent(threadId)}/archive`, {});
  renameLeadThread = (threadId: string, title: string) =>
    this.call<LeadThread>("PATCH", `/v1/lead/threads/${encodeURIComponent(threadId)}`, { title });
  setLeadThreadVisibility = (threadId: string, input: LeadThreadVisibilityBody) =>
    this.call<LeadThread>("PUT", `/v1/lead/threads/${encodeURIComponent(threadId)}/visibility`, input);
  approveLeadDelegation = (delegationId: string) =>
    this.call<LeadDelegation>("POST", `/v1/lead/delegations/${encodeURIComponent(delegationId)}/approve`, {});
  rejectLeadDelegation = (delegationId: string) =>
    this.call<LeadDelegation>("POST", `/v1/lead/delegations/${encodeURIComponent(delegationId)}/reject`, {});
  stopLeadDelegation = (delegationId: string) =>
    this.call<LeadDelegation>("POST", `/v1/lead/delegations/${encodeURIComponent(delegationId)}/stop`, {});
  needsYou = () => this.call<{ items: NeedsYouCard[] }>("GET", "/v1/needs-you").then((r) => r.items);
  /**
   * The Updates of the Inbox (`GET /v1/updates`), newest first; null when the service is older than this route (its
   * 404 "no such route"), so that the page can say so.
   */
  updates = async (): Promise<InboxUpdate[] | null> => {
    try {
      return (await this.call<{ items: InboxUpdate[] }>("GET", "/v1/updates")).items;
    } catch (error) {
      if (error instanceof ApiFailure && error.status === 404) return null;
      throw error;
    }
  };
  updateWorkItem = (projectId: string, itemId: string, input: UpdateWorkItemBody) =>
    this.call<WorkItem>("PATCH", `/v1/projects/${encodeURIComponent(projectId)}/work/${encodeURIComponent(itemId)}`, input);
  createWorkItem = (projectId: string, title: string, state: "proposed" | "ready" = "proposed", description = "", priority = 0, metadata: {
    labelIds?: string[]; sponsorUserId?: string | null; agentAssignee?: string | null;
  } = {}) =>
    this.call<WorkItem>("POST", `/v1/projects/${encodeURIComponent(projectId)}/work`, {
      title, description, priority, clientItemId: crypto.randomUUID(), dependencies: [],
      ...(state === "ready" ? { state } : {}), ...metadata,
    });
  promoteWorkItem = (projectId: string, itemId: string, expectedVersion: number) =>
    this.call<WorkItem>("POST", `/v1/projects/${encodeURIComponent(projectId)}/work/${encodeURIComponent(itemId)}/promote`, { expectedVersion });
  cancelWorkItem = (projectId: string, itemId: string, expectedVersion: number) =>
    this.call<WorkItem>("POST", `/v1/projects/${encodeURIComponent(projectId)}/work/${encodeURIComponent(itemId)}/cancel`, { expectedVersion, reason: "person_cancelled" });
  completeWorkItem = (projectId: string, itemId: string, expectedVersion: number) =>
    this.call<WorkItem>("POST", `/v1/projects/${encodeURIComponent(projectId)}/work/${encodeURIComponent(itemId)}/complete`, { expectedVersion });
  /** Record work done outside Orchestra: the item moves to done, with the pull requests (and the note as a comment). */
  recordWorkItem = (projectId: string, itemId: string, body: RecordWorkItemBody) =>
    this.call<WorkItem>("POST", `/v1/projects/${encodeURIComponent(projectId)}/work/${encodeURIComponent(itemId)}/record`, body);
  returnWorkItem = (projectId: string, itemId: string, expectedVersion: number) =>
    this.call<WorkItem>("POST", `/v1/projects/${encodeURIComponent(projectId)}/work/${encodeURIComponent(itemId)}/return`, { expectedVersion, reason: "review_failed" });
  workItem = (projectId: string, itemId: string) =>
    this.call<WorkItemDetail>("GET", `/v1/projects/${encodeURIComponent(projectId)}/work/${encodeURIComponent(itemId)}`);
  createSessionWorkItem = (projectId: string, prompt: string, sandboxName: string, clientItemId: string) =>
    this.call<WorkItem>("POST", `/v1/projects/${encodeURIComponent(projectId)}/sessions/work-item`, { prompt, sandboxName, clientItemId });
  linkProjectSession = (projectId: string, input: { sessionId: string; sandboxName: string; workItemId: string; clientItemId: string }) =>
    this.call<WorkItemDetail>("POST", `/v1/projects/${encodeURIComponent(projectId)}/sessions/link`, input);
  sessionWorkLinks = (projectId: string) =>
    this.call<{ items: SessionWorkLink[] }>("GET", `/v1/projects/${encodeURIComponent(projectId)}/sessions/links`).then((r) => r.items);
  workSessions = (projectId: string, itemId: string) =>
    this.call<{ items: SessionWorkLink[] }>("GET", `/v1/projects/${encodeURIComponent(projectId)}/work/${encodeURIComponent(itemId)}/sessions`).then((r) => r.items);
  reviewSessionWork = (projectId: string, itemId: string, expectedVersion: number) =>
    this.call<WorkItem>("POST", `/v1/projects/${encodeURIComponent(projectId)}/work/${encodeURIComponent(itemId)}/review`, { expectedVersion });
  workComments = (projectId: string, itemId: string) =>
    this.call<WorkCommentList>("GET", `/v1/projects/${encodeURIComponent(projectId)}/work/${encodeURIComponent(itemId)}/comments`);
  addWorkComment = (projectId: string, itemId: string, input: PersonWorkCommentBody) =>
    this.call<WorkComment>("POST", `/v1/projects/${encodeURIComponent(projectId)}/work/${encodeURIComponent(itemId)}/comments`, input);
  projectMemory = (projectId: string, before?: string) =>
    this.call<ProjectMemoryList>("GET", `/v1/projects/${encodeURIComponent(projectId)}/memory${before ? `?before=${encodeURIComponent(before)}` : ""}`);
  dispatchForItem = (projectId: string, itemId: string) =>
    this.call<DispatchItemResult>("GET", `/v1/projects/${encodeURIComponent(projectId)}/work/${encodeURIComponent(itemId)}/dispatch`);
  /** The summaries of all the dispatches of the project: no runs, no open requests, no pull requests. */
  dispatches = (projectId: string) =>
    this.call<DispatchList>("GET", `/v1/projects/${encodeURIComponent(projectId)}/dispatches`).then((r) => r.items);
  /**
   * The open and the most recent dispatches with their runs, open requests and pull requests (`?detail=1`). A server
   * that does not know `detail` answers with the summaries: those become dispatches with no runs and no pull requests.
   */
  dispatchDetails = (projectId: string, limit = DISPATCH_DETAIL_LIMIT) =>
    this.call<{ items: (Dispatch & Partial<Pick<DispatchDetail, "runs" | "openRequests" | "pullRequests">>)[] }>(
      "GET", `/v1/projects/${encodeURIComponent(projectId)}/dispatches?detail=1&limit=${limit}`,
    ).then((r) => r.items.map(withDetailFields));
  dispatchSettings = (projectId: string) =>
    this.call<DispatchSettings>("GET", `/v1/projects/${encodeURIComponent(projectId)}/settings/dispatch`);
  saveDispatchSettings = (projectId: string, settings: DispatchSettingsBody) =>
    this.call<DispatchSettings>("PUT", `/v1/projects/${encodeURIComponent(projectId)}/settings/dispatch`, settings);
  startDispatch = (projectId: string, itemId: string) =>
    this.call<DispatchDetail>("POST", `/v1/projects/${encodeURIComponent(projectId)}/work/${encodeURIComponent(itemId)}/dispatch`, {});
  resumeDispatch = (projectId: string, itemId: string) =>
    this.call<DispatchDetail>("POST", `/v1/projects/${encodeURIComponent(projectId)}/work/${encodeURIComponent(itemId)}/dispatch/resume`, {});
  submitHeldDispatch = (projectId: string, itemId: string, expectedVersion: number) =>
    this.call<WorkItem>("POST", `/v1/projects/${encodeURIComponent(projectId)}/work/${encodeURIComponent(itemId)}/dispatch/submit`, { expectedVersion });
  cancelDispatch = (projectId: string, itemId: string) =>
    this.call<DispatchDetail>("POST", `/v1/projects/${encodeURIComponent(projectId)}/work/${encodeURIComponent(itemId)}/dispatch/cancel`, {});
  leadThread = (threadId: string) => this.call<LeadThread>("GET", `/v1/lead/threads/${encodeURIComponent(threadId)}`);
  leadDelegation = (delegationId: string) => this.call<LeadDelegationDetail>("GET", `/v1/lead/delegations/${encodeURIComponent(delegationId)}`);

  // Overview canvases (`/v1/projects/{id}/canvases`) and the data that only canvases read.
  canvases = (projectId: string) => this.call<CanvasList>("GET", `${this.canvasPath(projectId)}`);
  canvas = (projectId: string, canvasId: string) => this.call<Canvas>("GET", `${this.canvasPath(projectId)}/${encodeURIComponent(canvasId)}`);
  createCanvas = (projectId: string, input: { document?: unknown; source?: "editor" | "import"; fromTemplateId?: string; clientId?: string }) =>
    this.call<Canvas>("POST", this.canvasPath(projectId), input);
  saveCanvas = (projectId: string, canvasId: string, document: unknown, expectedVersion: number, source: "editor" | "import" = "editor") =>
    this.call<Canvas>("PUT", `${this.canvasPath(projectId)}/${encodeURIComponent(canvasId)}`, { document, expectedVersion, source });
  deleteCanvas = (projectId: string, canvasId: string) => this.call<void>("DELETE", `${this.canvasPath(projectId)}/${encodeURIComponent(canvasId)}`);
  canvasVersions = (projectId: string, canvasId: string) =>
    this.call<CanvasVersionList>("GET", `${this.canvasPath(projectId)}/${encodeURIComponent(canvasId)}/versions`);
  canvasVersion = (projectId: string, canvasId: string, version: number) =>
    this.call<CanvasVersionDetail>("GET", `${this.canvasPath(projectId)}/${encodeURIComponent(canvasId)}/versions/${version}`);
  setCanvasChoice = (projectId: string, choice: CanvasChoiceBody) => this.call<CanvasChoiceBody>("PUT", `${this.canvasPath(projectId)}/choice`, choice);
  publishCanvas = (projectId: string, canvasId: string, templateId?: string) =>
    this.call<CanvasSummary>("POST", `${this.canvasPath(projectId)}/${encodeURIComponent(canvasId)}/publish`, templateId ? { templateId } : {});
  setProjectDefaultCanvas = (projectId: string, templateId: string | null) =>
    this.call<{ templateId: string | null }>("PUT", `${this.canvasPath(projectId)}/project-default`, { templateId });
  trustCanvas = (projectId: string, canvasId: string, version: number) =>
    this.call<Canvas>("POST", `${this.canvasPath(projectId)}/${encodeURIComponent(canvasId)}/trust`, { version });
  canvasState = (projectId: string, canvasId: string) =>
    this.call<CanvasState>("GET", `${this.canvasPath(projectId)}/${encodeURIComponent(canvasId)}/state`);
  saveCanvasState = (projectId: string, canvasId: string, key: string, value: unknown) =>
    this.call<void>("PUT", `${this.canvasPath(projectId)}/${encodeURIComponent(canvasId)}/state/${encodeURIComponent(key)}`, { value });
  /**
   * The lead's proposals for a personal canvas of the caller, and the open canvas thread; null when the service is older
   * than edit with the lead (its 404 "no such route"), so that the aside can say so.
   */
  canvasProposals = async (projectId: string, canvasId: string): Promise<CanvasProposalList | null> => {
    try {
      return await this.call<CanvasProposalList>("GET", `${this.canvasPath(projectId)}/${encodeURIComponent(canvasId)}/proposals`);
    } catch (error) {
      if (isMissingRoute(error)) return null;
      throw error;
    }
  };
  askCanvasLead = (projectId: string, canvasId: string, input: { prompt: string; clientId: string; document?: CanvasDocument }) =>
    this.call<CanvasLeadAskResult>("POST", `${this.canvasPath(projectId)}/${encodeURIComponent(canvasId)}/lead`, input);
  decideCanvasProposal = (projectId: string, canvasId: string, proposalId: string, decision: "accepted" | "rejected") =>
    this.call<CanvasProposal>("POST", `${this.canvasPath(projectId)}/${encodeURIComponent(canvasId)}/proposals/${encodeURIComponent(proposalId)}/decision`, { decision });
  workHistory = (projectId: string, days: number) =>
    this.call<WorkHistory>("GET", `/v1/projects/${encodeURIComponent(projectId)}/work-history?days=${days}`);
  completedByAgent = (projectId: string, days: number, bucket: "day" | "week") =>
    this.call<CompletedByAgent>("GET", `/v1/projects/${encodeURIComponent(projectId)}/metrics/completed-by-agent?days=${days}&bucket=${bucket}`);
  private canvasPath = (projectId: string) => `/v1/projects/${encodeURIComponent(projectId)}/canvases`;

  silentSandToken = () => this.auth.silentSandToken();
  sandToken = () => this.auth.sandToken();
  sandAvailable = async () => this.devSand !== null || (await this.auth.sandToken()) !== null;
  connectSand = () => this.auth.connectSand();
  searchSandTranscripts = (query: string) => this.devSand ? Promise.resolve([]) : this.requireSand().searchTranscripts(query);
  subscribeSandSessions = (onChange: () => void): (() => void) => this.devSand
    ? this.devSand.subscribeList("", onChange)
    : this.requireSand().subscribeList(onChange);
  projectSessions = (projectId: string): Promise<SessionSummary[]> => this.devSand
    ? this.devSand.listSessions(projectId)
    : this.requireSand().listSessions({ labels: { "orchestra.project": projectId } });
  plainSessions = (): Promise<SessionSummary[]> => this.devSand
    ? this.devSand.listPlainSessions()
    : this.requireSand().listSessions().then((sessions) => sessions.filter((session) => session.labels?.["orchestra.project"] === undefined));
  sandSession = (id: string): Promise<SessionSnapshot | undefined> => this.devSand
    ? this.devSand.getSession(id)
    : this.requireSand().getSession(id);
  subscribeSand = (id: string, after: number, onEvent: (event: StreamEvent) => void): (() => void) => this.devSand
    ? this.devSand.subscribe(id, after, onEvent)
    : this.requireSand().subscribe(id, after, onEvent);
  sandModels = (harness: string): Promise<ModelChoices> => this.devSand ? Promise.resolve(this.devSand.models()) : this.requireSand().listModels(harness);
  sandBackend = async (): Promise<string | null> => {
    if (this.devSand) return this.devSand.backend();
    const sand = this.requireSand();
    const overview = await sand.getSandboxes();
    return overview.cloud && overview.terminals ? overview.cloud.backend : null;
  };
  createProjectSession = async (projectId: string, backendId: string, prompt: string, model: string | undefined, repositories: ProjectRepo[], approvalMode: ApprovalMode = "auto", workItemId?: string, clientItemId = crypto.randomUUID(), sandboxName = `orchestra-${crypto.randomUUID().slice(0, 8)}`): Promise<string> => {
    const requiredState = workItemId ? "ready" : "in_work";
    const item = workItemId
      ? (await this.workItems(projectId, "ready")).find((candidate) => candidate.id === workItemId)
      : await this.createSessionWorkItem(projectId, prompt, sandboxName, clientItemId);
    if (!item) throw new ApiFailure(409, "invalid_state", "The selected work item is no longer ready.");
    if (item.state !== requiredState) throw new ApiFailure(409, "invalid_state", "The work item has already moved; select a ready item or create a new one.");
    const sessionId = this.devSand
      ? await this.devSand.createSession(projectId, prompt, model, approvalMode)
      : (await this.requireSand().createSession(createProjectSessionInput({
        projectId,
        workItemId: item.id,
        backendId,
        prompt,
        model,
        sandboxName,
        repositories,
        approvalMode,
      }))).id;
    await this.linkProjectSession(projectId, { sessionId, sandboxName, workItemId: item.id, clientItemId });
    return sessionId;
  };
  /** Creates a blank cloud session without an Orchestra project id or labels. */
  createPlainSession = async (backendId: string, model: string): Promise<string> => {
    if (this.devSand) return this.devSand.createPlainSession(model);
    const created = await this.requireSand().createSession({
      newSandbox: true,
      repos: [],
      backendId,
      harness: "omp",
      environment: "",
      prompt: "",
      model,
      approvalMode: "auto",
    });
    return created.id;
  };
  sandMarkRead = (id: string): Promise<void> => this.devSand ? this.devSand.markRead(id) : this.requireSand().markRead(id);
  sandSendPrompt = (id: string, text: string, intent: "queue" | "steer"): Promise<void> => this.devSand
    ? this.devSand.sendPrompt(id, text, intent)
    : this.requireSand().sendPrompt(id, text, intent);
  sandCancelPrompt = (id: string, promptId: string): Promise<void> => this.devSand ? this.devSand.cancelPrompt(id, promptId) : this.requireSand().cancelPrompt(id, promptId);
  sandConfigure = (id: string, settings: { model: string }): Promise<void> => this.devSand ? this.devSand.configure(id, settings) : this.requireSand().configure(id, settings);
  sandSetApprovalMode = (id: string, approvalMode: ApprovalMode): Promise<void> => this.devSand
    ? this.devSand.setApprovalMode(id, approvalMode)
    : this.requireSand().setApprovalMode(id, approvalMode);
  sandRetryPrompt = (id: string, promptId: string, model?: string): Promise<void> => this.devSand
    ? this.devSand.retryPrompt(id, promptId, model)
    : this.requireSand().retryPrompt(id, promptId, model);
  sandAnswerRequest = (id: string, requestId: string, decision: RequestDecision): Promise<void> => this.devSand
    ? this.devSand.answerRequest(id, requestId, decision)
    : this.requireSand().answerRequest(id, requestId, decision);
  sandInterrupt = (id: string): Promise<void> => this.devSand ? this.devSand.interrupt(id) : this.requireSand().interrupt(id);
  private requireSand(): HttpApi {
    if (!this.sandApi) throw new Error("Sand sessions are not configured.");
    return this.sandApi;
  }
  sandLink = (sessionId: string): string | null =>
    this.auth.sandWebUrl ? `${this.auth.sandWebUrl.replace(/\/+$/, "")}/app/s/${encodeURIComponent(sessionId)}` : null;
}

/** The message of a failure, for the page. */
export function describe(error: unknown): string {
  if (error instanceof ApiFailure) {
    if (error.code === "not_found") return "Not found, or you have no access to it.";
    return error.message;
  }
  return error instanceof Error ? error.message : String(error);
}
