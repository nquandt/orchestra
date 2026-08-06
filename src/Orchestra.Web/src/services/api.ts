import { getAccessToken, localDevAuthHeaders } from '../auth/msalConfig';
import type { components } from '@orchestra/api-contract';

// ADR-14: types generated from the Orchestra.Api OpenAPI document. Regenerate with
// ./scripts/generate-api-types.sh — do not hand-edit src/Orchestra.ApiContract/api-types.ts.
type Schemas = components['schemas'];

// Vite injects base URL at build time for SPA assets.
// Our API routes are served by the same origin, so keep it empty.
const API_BASE = '';

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------

/**
 * Wraps fetch, automatically attaching the Bearer token from MSAL.
 * Falls back to an unauthenticated request if token acquisition fails
 * (which will result in a 401 from the API).
 */
async function apiFetch(path: string, init?: RequestInit): Promise<Response> {
  let token: string | null = null;
  try {
    token = await getAccessToken();
  } catch {
    // No authenticated user — the API will return 401.
  }

  // Local-dev identity headers are applied FIRST so a real bearer token always wins, mirroring the
  // API's own scheme selector. They are empty unless the API reported localDevAuth.
  const authHeader: Record<string, string> = token
    ? { Authorization: `Bearer ${token}` }
    : localDevAuthHeaders();

  return fetch(`${API_BASE}${path}`, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...authHeader,
      ...(init?.headers as Record<string, string> | undefined),
    },
  });
}

/**
 * An API refusal, carrying the status so callers can tell the two apart.
 *
 * The 404/403 split is a deliberate part of the access-control design (ADR-18 decision 4), and it
 * only means anything if the client preserves it:
 *
 * - **404** — the row is not readable by you. It may or may not exist; the API declines to say,
 *   because confirming existence is itself a leak. Render "not found", never "no permission".
 * - **403** — you can read it but may not do this. Say so plainly; the user can ask for access.
 *
 * Collapsing these into one "request failed" is how a client re-leaks what the API worked to hide,
 * by telling a user that something they cannot see nevertheless exists.
 */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'ApiError';
  }

  /** Not readable. Do not imply the resource exists. */
  get isNotFound(): boolean { return this.status === 404; }

  /** Readable, but this action is not permitted. */
  get isForbidden(): boolean { return this.status === 403; }
}

/** Reads the API's error body, which uses `error`/`detail`/`title` depending on the endpoint. */
async function toApiError(res: Response, fallback: string): Promise<ApiError> {
  const body = await res.json().catch(() => ({}));
  return new ApiError(res.status, body.error || body.detail || body.title || `${fallback} (${res.status})`);
}

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

// Generated from Orchestra.Domain.Models.Job (ADR-14). The generated schema marks every
// property optional (nullable-reference inference from System.Text.Json), which is looser
// than the API actually guarantees — Job responses always include id/projectId/etc. Re-widen
// the fields callers rely on being present so existing call sites don't need `!` everywhere.
export type Job = Schemas['Job'] & {
  id: string;
  projectId: string;
  repoUrl: string;
  branch: string;
  prompt: string;
  model: string;
  status: string;
  createdAt: string;
  costUsd: number;
};

export type JobUsageTotals = Required<Schemas['JobUsageTotals']>;

export interface Model {
  id: string;
  name: string;
  provider: string;
}

export const DEFAULT_MODEL = 'gpt-5.4-nano';

/** $0 shows as "$0.00"; sub-cent costs still show ("<$0.01") instead of rounding to $0.00. */
export function formatCost(usd: number | string | undefined | null): string {
  const n = Number(usd ?? 0);
  if (n === 0) return '$0.00';
  if (n < 0.01) return '<$0.01';
  return `$${n.toFixed(2)}`;
}

// ---------------------------------------------------------------------------
// Jobs
// ---------------------------------------------------------------------------

export async function fetchJobs(opts?: { includeArchived?: boolean }): Promise<Job[]> {
  const params = new URLSearchParams();
  if (opts?.includeArchived) params.set('includeArchived', 'true');
  const qs = params.toString();
  const res = await apiFetch(`/api/jobs${qs ? `?${qs}` : ''}`);
  if (!res.ok) throw await toApiError(res, 'Failed to load jobs');
  return res.json();
}

/**
 * One job.
 *
 * This used to `return res.json()` without checking `res.ok`, which meant a 404
 * or 403 was parsed as if it were a Job: the caller got a ProblemDetails object
 * with no `id` and no `status`, and rendered a detail page of blanks instead of
 * saying the job was not readable. Under the phase-6 rules a colleague's job is
 * a routine 404, so that path was reachable by anyone, not just on error.
 */
export async function fetchJob(id: string): Promise<Job> {
  const res = await apiFetch(`/api/jobs/${id}`);
  if (!res.ok) throw await toApiError(res, 'Failed to load job');
  return res.json();
}

export async function createJob(req: {
  repoUrl: string;
  prompt: string;
  branch?: string;
  model?: string;
  credentialName?: string;
  projectId?: string;
  title?: string;
  description?: string;
}): Promise<Job> {
  const res = await apiFetch('/api/jobs', {
    method: 'POST',
    body: JSON.stringify(req),
  });
  // Unchecked before: a refused creation (a breached spend limit returns 429) was
  // parsed as a Job, so the portal navigated to a detail page for a job that was
  // never created instead of showing the refusal.
  if (!res.ok) throw await toApiError(res, 'Failed to create job');
  return res.json();
}

export async function cancelJob(id: string): Promise<void> {
  const res = await apiFetch(`/api/jobs/${id}`, { method: 'DELETE' });
  if (!res.ok) throw await toApiError(res, 'Failed to cancel job');
}

export async function archiveJob(id: string): Promise<Job> {
  const res = await apiFetch(`/api/jobs/${id}/archive`, { method: 'POST' });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error || `Archive failed (${res.status})`);
  }
  return res.json();
}

// ---------------------------------------------------------------------------
// SSE — EventSource does not support custom headers, so we pass the token as
// a query parameter (?access_token=...). The API extracts it in the JWT Bearer
// OnMessageReceived handler.
// ---------------------------------------------------------------------------

export async function subscribeToEvents(
  jobId: string,
  onEvent: (data: unknown) => void,
  sinceParam?: string,
): Promise<() => void> {
  let url = `${API_BASE}/api/jobs/${jobId}/events`;
  // sinceParam is "?since=<id>" — append before the access_token
  if (sinceParam) url += sinceParam;
  try {
    const token = await getAccessToken();
    url += (url.includes('?') ? '&' : '?') + `access_token=${encodeURIComponent(token)}`;
  } catch { /* proceed without token */ }

  const es = new EventSource(url);
  es.onmessage = (e) => {
    try {
      const parsed = JSON.parse(e.data);
      if (e.lastEventId) parsed._sseId = e.lastEventId;
      onEvent(parsed);
    } catch {
      onEvent({ raw: e.data });
    }
  };
  return () => es.close();
}

export async function subscribeToAllEvents(
  onEvent: (evt: JobEventDto) => void,
): Promise<() => void> {
  let url = `${API_BASE}/api/events/stream`;
  try {
    const token = await getAccessToken();
    url += `?access_token=${encodeURIComponent(token)}`;
  } catch { /* proceed without token */ }

  const es = new EventSource(url);
  es.onmessage = (e) => {
    try {
      onEvent(JSON.parse(e.data));
    } catch {}
  };
  return () => es.close();
}

// ---------------------------------------------------------------------------
// Models
// ---------------------------------------------------------------------------

export async function fetchModels(): Promise<Model[]> {
  const res = await apiFetch('/api/models');
  if (!res.ok) throw await toApiError(res, 'Failed to load models');
  return res.json();
}

// ---------------------------------------------------------------------------
// HITL
// ---------------------------------------------------------------------------

export async function sendHitlResponse(jobId: string, payload: unknown): Promise<void> {
  const res = await apiFetch(`/api/jobs/${jobId}/hitl/respond`, {
    method: 'POST',
    body: JSON.stringify({ payload }),
  });
  if (!res.ok) throw await toApiError(res, 'Failed to send response');
}

// ---------------------------------------------------------------------------
// Credentials
// ---------------------------------------------------------------------------

export interface GitCredentialInfo {
  name: string;
  type: string;
}

export async function fetchCredentials(): Promise<GitCredentialInfo[]> {
  const res = await apiFetch('/api/credentials');
  if (!res.ok) throw await toApiError(res, 'Failed to load credentials');
  return res.json();
}

// ---------------------------------------------------------------------------
// Tasks
// ---------------------------------------------------------------------------

export type TaskStatus = 'Pending' | 'Ready' | 'Assigned' | 'WaitingHuman' | 'InReview' | 'Completed' | 'Failed' | 'Cancelled';

// Generated from the /api/tasks TaskDto response shape (ADR-14). `status` is generated as
// `string` (the API serializes the TaskStatuses constant, not a real enum) and `priority` is
// generated as `number | string` (a known quirk of the current preview .NET 10 OpenApi
// generator's int32 schema emission) — both narrowed back here to what the API actually sends.
export type AgentTask = Omit<Schemas['TaskDto'], 'status' | 'priority' | 'childrenCount' | 'sourceJob' | 'assignedJob'> & {
  status: TaskStatus;
  priority: number;
  childrenCount?: number | null;
  sourceJob?: TaskSourceJob | null;
  assignedJob?: TaskAssignedJob | null;
};

export type TaskAssignedJob = Omit<Schemas['TaskAssignedJobDto'], 'prId'> & { prId?: number | null };

export type TaskSourceJob = Schemas['TaskSourceJobDto'];

// Server accepts dependencyIds as string[] (joined server-side for storage).
// Partial: the C# record marks every property required in the schema, but all
// except title are nullable and optional on the wire.
export type CreateTaskRequest = Partial<Schemas['CreateTaskRequest']> & { title: string };

export interface UpdateTaskRequest {
  title?: string;
  status?: TaskStatus;
  description?: string;
  roleId?: string;
  mode?: string;
  priority?: number;
  assignedJobId?: string;
  projectId?: string;
}

// Server now returns ProjectDto (project fields + repoIds). Local shape until the
// generated api-contract is refreshed (./scripts/generate-api-types.sh).
export interface Project {
  id: string;
  name: string;
  repoUrl: string;
  branch: string;
  defaultModel: string;
  defaultMode: string;
  createdAt: string;
  repoIds: string[];
}

export async function fetchProjects(): Promise<Project[]> {
  const res = await apiFetch('/api/projects');
  if (!res.ok) throw await toApiError(res, 'Failed to load projects');
  return res.json();
}

/** Total cost/tokens across every job in this project (rolled up from all its tasks). */
export async function fetchProjectUsage(id: string): Promise<JobUsageTotals> {
  const res = await apiFetch(`/api/projects/${id}/usage`);
  if (!res.ok) throw await toApiError(res, 'Failed to load project usage');
  return res.json();
}

export async function createProject(req: {
  name: string;
  repoIds?: string[];
  defaultModel?: string;
  defaultMode?: string;
}): Promise<Project> {
  const res = await apiFetch('/api/projects', { method: 'POST', body: JSON.stringify(req) });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error || err.detail || `Failed to create project (${res.status})`);
  }
  return res.json();
}

export async function updateProject(id: string, req: {
  name?: string;
  repoIds?: string[];
  defaultModel?: string;
  defaultMode?: string;
}): Promise<Project> {
  const res = await apiFetch(`/api/projects/${id}`, { method: 'PATCH', body: JSON.stringify(req) });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error || err.detail || `Failed to update project (${res.status})`);
  }
  return res.json();
}

// ---------------------------------------------------------------------------
// Repo registry (spec/openspecs/projects-and-repos.md)
// ---------------------------------------------------------------------------

export interface Repo {
  id: string;
  name: string;
  url: string;
  defaultBranch: string;
  credentialName?: string | null;
  provider: string;
  description?: string | null;
  createdAt: string;
}

export async function fetchRepos(): Promise<Repo[]> {
  const res = await apiFetch('/api/repos');
  if (!res.ok) throw await toApiError(res, 'Failed to load repos');
  return res.json();
}

export async function createRepo(req: {
  name?: string;
  url: string;
  defaultBranch?: string;
  credentialName?: string;
  description?: string;
}): Promise<Repo> {
  const res = await apiFetch('/api/repos', { method: 'POST', body: JSON.stringify(req) });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error || err.detail || `Failed to create repo (${res.status})`);
  }
  return res.json();
}

export async function updateRepo(id: string, req: {
  name?: string;
  url?: string;
  defaultBranch?: string;
  credentialName?: string;
  description?: string;
}): Promise<Repo> {
  const res = await apiFetch(`/api/repos/${id}`, { method: 'PATCH', body: JSON.stringify(req) });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error || err.detail || `Failed to update repo (${res.status})`);
  }
  return res.json();
}

export async function deleteRepo(id: string): Promise<void> {
  const res = await apiFetch(`/api/repos/${id}`, { method: 'DELETE' });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error || err.detail || `Failed to delete repo (${res.status})`);
  }
}

export async function verifyRepo(id: string): Promise<{ branch: string; source: string }> {
  const res = await apiFetch(`/api/repos/${id}/verify`, { method: 'POST' });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error || err.detail || `Verification failed (${res.status})`);
  }
  return res.json();
}

export async function fetchDefaultBranch(
  repoUrl: string,
  credentialName?: string,
  signal?: AbortSignal,
): Promise<{ branch: string; source: string }> {
  const params = new URLSearchParams({ repoUrl });
  if (credentialName) params.set('credentialName', credentialName);
  const res = await apiFetch(`/api/repos/default-branch?${params.toString()}`, { signal });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error || `Branch discovery failed (${res.status})`);
  }
  return res.json();
}

export async function fetchTasks(filters?: {
  projectId?: string;
  status?: string;
  roleId?: string;
}): Promise<AgentTask[]> {
  const params = new URLSearchParams();
  if (filters?.projectId) params.set('projectId', filters.projectId);
  if (filters?.status) params.set('status', filters.status);
  if (filters?.roleId) params.set('roleId', filters.roleId);
  const qs = params.toString();
  const res = await apiFetch(`/api/tasks${qs ? `?${qs}` : ''}`);
  if (!res.ok) throw await toApiError(res, 'Failed to load tasks');
  return res.json();
}

/** Enqueue PR status checks for tasks with open PRs (In Review / Assigned + completed job). */
export async function refreshTasksPrStatus(filters?: {
  projectId?: string;
  status?: string;
  roleId?: string;
}): Promise<{ enqueued: number }> {
  const params = new URLSearchParams();
  if (filters?.projectId) params.set('projectId', filters.projectId);
  if (filters?.status) params.set('status', filters.status);
  if (filters?.roleId) params.set('roleId', filters.roleId);
  const qs = params.toString();
  const res = await apiFetch(`/api/tasks/refresh-pr${qs ? `?${qs}` : ''}`, { method: 'POST' });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.detail || err.error || err.title || `PR refresh failed (${res.status})`);
  }
  return res.json();
}

export async function fetchTask(id: string): Promise<AgentTask> {
  const res = await apiFetch(`/api/tasks/${id}`);
  if (!res.ok) throw await toApiError(res, 'Failed to load task');
  return res.json();
}

/** Total cost/tokens across every job (session) this task has run, past and present. */
export async function fetchTaskUsage(id: string): Promise<JobUsageTotals> {
  const res = await apiFetch(`/api/tasks/${id}/usage`);
  if (!res.ok) throw await toApiError(res, 'Failed to load task usage');
  return res.json();
}

export async function createTask(req: CreateTaskRequest): Promise<AgentTask> {
  const res = await apiFetch('/api/tasks', {
    method: 'POST',
    body: JSON.stringify(req),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.detail || err.error || err.title || `Failed to create task (${res.status})`);
  }
  return res.json();
}

export async function updateTask(id: string, req: UpdateTaskRequest): Promise<AgentTask> {
  const res = await apiFetch(`/api/tasks/${id}`, {
    method: 'PATCH',
    body: JSON.stringify(req),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.detail || err.error || err.title || `Failed to update task (${res.status})`);
  }
  return res.json();
}

export async function completeTask(id: string, summary: string, artifacts?: string[]): Promise<void> {
  const res = await apiFetch(`/api/tasks/${id}/complete`, {
    method: 'POST',
    body: JSON.stringify({ summary, artifacts }),
  });
  if (!res.ok) throw await toApiError(res, 'Failed to complete task');
}

export async function failTask(id: string, reason: string, severity: string): Promise<void> {
  const res = await apiFetch(`/api/tasks/${id}/fail`, {
    method: 'POST',
    body: JSON.stringify({ reason, severity }),
  });
  if (!res.ok) throw await toApiError(res, 'Failed to fail task');
}

export async function runTask(id: string, model?: string): Promise<{ job: Job; task: AgentTask }> {
  const res = await apiFetch(`/api/tasks/${id}/run`, {
    method: 'POST',
    body: JSON.stringify(model ? { model } : {}),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error || err.detail || `Failed to run task (${res.status})`);
  }
  return res.json();
}

export async function approveTask(id: string): Promise<AgentTask> {
  const res = await apiFetch(`/api/tasks/${id}/approve`, { method: 'POST' });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error || err.detail || `Failed to approve task (${res.status})`);
  }
  return res.json();
}

export async function fetchTaskJobs(taskId: string): Promise<Job[]> {
  const res = await apiFetch(`/api/tasks/${taskId}/jobs`);
  if (!res.ok) throw await toApiError(res, 'Failed to load task jobs');
  return res.json();
}

// ---------------------------------------------------------------------------
// Sessions (spec/openspecs/web-portal-agent.md Phase W1)
// Interactive remote sessions — not jobs. Transcript streaming is handled by
// RemoteSession from @orchestra/agent-client/remote, not by these helpers.
// ---------------------------------------------------------------------------

export interface SessionRepo {
  name: string;
  url: string;
  branch: string;
  prUrl?: string | null;
}

/** Who else in the tenant may read this transcript (access-control phase 6). */
export type Visibility = 'private' | 'team' | 'project';

/**
 * What the caller may do with a session: read < steer < own.
 *
 * The API sends this so a client can hide controls it would only get a 403 from, rather than
 * letting the user discover the rule by being refused. Treat an absent value as the weakest
 * (`read`) — never as permission.
 */
export type SessionAccess = 'read' | 'steer' | 'own';

export interface Session {
  id: string;
  repoUrl: string;
  branch: string;
  status: string;
  model: string;
  prUrl?: string | null;
  createdAt: string;
  completedAt?: string | null;
  /** Present for multi-repo sessions (Phase W4); null/absent for single/no-repo. */
  repos?: SessionRepo[] | null;
  visibility?: Visibility;
  /** Only populated by GET /api/sessions/{id} — the list endpoint does not resolve per-row access. */
  access?: SessionAccess | null;
  /** Which agent runs this. Null/'orca' = the built-in harness. */
  harness?: string | null;
  /** The mode the session was CREATED with. Mid-session switches arrive as transcript events. */
  agentMode?: AgentMode | null;
}

export function canSteer(s: Session | null | undefined): boolean {
  return s?.access === 'steer' || s?.access === 'own';
}

export function isOwner(s: Session | null | undefined): boolean {
  return s?.access === 'own';
}

/** Add a repo to a running session (Phase W5): registry id, applied at the next turn boundary. */
export async function addSessionRepo(id: string, repoId: string): Promise<Session> {
  const res = await apiFetch(`/api/sessions/${id}/repos`, {
    method: 'POST',
    body: JSON.stringify({ repoId }),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.detail || err.error || `Failed to add repo (${res.status})`);
  }
  return res.json();
}

/** What the agent is allowed to do. `agent` is the default and today's behavior. */
export type AgentMode = 'agent' | 'plan' | 'ask';

export type Harness = components['schemas']['HarnessResponse'];

/** The harnesses this deployment advertises, so the picker is not hardcoded here. */
export async function fetchHarnesses(): Promise<Harness[]> {
  const res = await apiFetch('/api/harnesses');
  if (!res.ok) return [];
  return res.json();
}

/**
 * Switch the agent's mode mid-session.
 *
 * A command to a running sandbox, not a write to the session row: the column records
 * what was asked for at creation and the transcript records what happened. There is
 * deliberately no matching harness switch — a harness is a process already running.
 */
export async function setSessionMode(id: string, mode: AgentMode): Promise<void> {
  const res = await apiFetch(`/api/sessions/${id}/mode`, {
    method: 'POST',
    body: JSON.stringify({ mode }),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.detail || err.error || `Failed to switch mode (${res.status})`);
  }
}

/** One line of a published plan — same shape `useSessionPlan` renders. */
export interface PlanEntry {
  content: string;
  priority: 'high' | 'medium' | 'low';
  status: 'pending' | 'in_progress' | 'completed';
}

/**
 * "Build": act on a published plan without a new session. One atomic command — switch
 * to agent mode, then run the plan as the next turn — rather than `setSessionMode` +
 * a follow-up fired separately, which would leave a window where the mode switch lands
 * but the follow-up call fails, silently stranding the session in agent mode having
 * never been told the plan.
 *
 * `fresh: true` ("Build") resets rolling-memory bookkeeping first, so the model's next
 * request is just the plan — none of the plan-mode investigation. `fresh: false`
 * ("Build (keep context)") keeps the full conversation in play.
 */
export async function buildFromPlan(id: string, entries: PlanEntry[], fresh: boolean): Promise<void> {
  const res = await apiFetch(`/api/sessions/${id}/build-from-plan`, {
    method: 'POST',
    body: JSON.stringify({ entries, fresh }),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.detail || err.error || `Failed to build from plan (${res.status})`);
  }
}

export async function fetchSessions(): Promise<Session[]> {
  const res = await apiFetch('/api/sessions');
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.detail || err.error || `Failed to load sessions (${res.status})`);
  }
  return res.json();
}

/** Create a session from the portal: registry repo (repoIds, ≤1 for now) or repo-less. */
export async function createSession(req: {
  repoIds?: string[];
  branch?: string;
  prompt?: string;
  model?: string;
  projectId?: string;
  title?: string;
  /** Omit for the default built-in harness. Unknown ids are accepted and fail at the worker. */
  harness?: string;
  /** Omit for `agent`, which is the default and today's behavior. */
  agentMode?: AgentMode;
}): Promise<Session> {
  const res = await apiFetch('/api/sessions', { method: 'POST', body: JSON.stringify(req) });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.detail || err.error || `Failed to create session (${res.status})`);
  }
  return res.json();
}

export async function fetchSession(id: string): Promise<Session | null> {
  const res = await apiFetch(`/api/sessions/${id}`);
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`Failed to load session (${res.status})`);
  return res.json();
}

/** End the session: the worker pushes its final state and exits (async — status flips a few seconds later). */
/**
 * Publish the session's work branch. Sessions do not push on their own unless the deployment
 * enables it, so this is how work leaves a sandbox before it is deleted.
 */
export async function pushSessionBranch(id: string): Promise<Session> {
  const res = await apiFetch(`/api/sessions/${id}/push`, { method: 'POST' });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.detail || err.error || `Failed to push branch (${res.status})`);
  }
  return res.json();
}

export async function endSession(id: string): Promise<void> {
  const res = await apiFetch(`/api/sessions/${id}`, { method: 'DELETE' });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.detail || err.error || `Failed to end session (${res.status})`);
  }
}

// ---------------------------------------------------------------------------
// Session visibility and sharing (access control phase 6 / 8)
//
// Both are creator-only. A remote session is a person's working transcript, and the authority to
// expose it is deliberately NOT an administrative one — a team admin cannot share your session
// (ADR-18, rejected alternatives). Expect 403 for anyone but the owner.
// ---------------------------------------------------------------------------

export type ShareRole = 'viewer' | 'collaborator';

export interface SessionShare {
  principalId: string;
  role: ShareRole;
  grantedByPrincipalId?: string | null;
  createdAt: string;
}

export async function setSessionVisibility(id: string, visibility: Visibility): Promise<Session> {
  const res = await apiFetch(`/api/sessions/${id}`, {
    method: 'PATCH',
    body: JSON.stringify({ visibility }),
  });
  if (!res.ok) throw await toApiError(res, 'Failed to change visibility');
  return res.json();
}

export async function fetchSessionShares(id: string): Promise<SessionShare[]> {
  const res = await apiFetch(`/api/sessions/${id}/shares`);
  if (!res.ok) throw await toApiError(res, 'Failed to load shares');
  return res.json();
}

export async function shareSession(id: string, principalId: string, role: ShareRole): Promise<SessionShare> {
  const res = await apiFetch(`/api/sessions/${id}/shares`, {
    method: 'POST',
    body: JSON.stringify({ principalId, role }),
  });
  // A `collaborator` share additionally requires the grantee to hold project read, checked here AND
  // again at every use — so this can legitimately fail with 400 for a person you can otherwise see.
  if (!res.ok) throw await toApiError(res, 'Failed to share session');
  return res.json();
}

export async function revokeSessionShare(id: string, principalId: string): Promise<void> {
  const res = await apiFetch(`/api/sessions/${id}/shares/${principalId}`, { method: 'DELETE' });
  if (!res.ok) throw await toApiError(res, 'Failed to revoke share');
}

// ---------------------------------------------------------------------------
// Session file explorer
//
// The sandbox is unreachable from the browser, so these are not ordinary GETs.
// `requestSessionFs` posts a question and gets back a ticket; the answer arrives
// later as an `fs_result` frame on the session's SSE stream carrying the same
// requestId. `useSessionFs` does the matching — see that hook for the flow.
// ---------------------------------------------------------------------------

export type FsOp = 'fs_list' | 'fs_read' | 'fs_diff';

export interface FsEntry {
  path: string;
  name: string;
  type: 'file' | 'dir';
  size?: number;
  /** Git porcelain status ("M", "A", "??"…), present only when the file differs from HEAD. */
  status?: string;
  /** A directory deliberately not walked (node_modules and friends). Expandable on demand. */
  collapsed?: boolean;
}

/** One changed file in a per-turn `fs_changes` summary. */
export interface ChangedFile {
  path: string;
  status: string;
  insertions: number;
  deletions: number;
}

/** A persisted per-turn change summary. Survives the sandbox, unlike the live fs ops. */
export interface FsChanges {
  files: ChangedFile[];
  diff: string;
  truncated: boolean;
  at: number;
  reason: string;
}

export type FsResult =
  | { op: 'fs_list'; ok: true; path: string; entries: FsEntry[]; truncated: boolean }
  | { op: 'fs_read'; ok: true; path: string; content?: string; binary: boolean; size: number; truncated: boolean }
  | { op: 'fs_diff'; ok: true; path: string | null; diff: string; truncated: boolean; base: string | null }
  | { op: FsOp; ok: false; error: string };

/**
 * Ask the session's sandbox a filesystem question. Returns the requestId to match
 * the eventual `fs_result` against — not the answer.
 */
export async function requestSessionFs(
  id: string,
  op: FsOp,
  opts?: { path?: string; depth?: number },
): Promise<{ requestId: string; op: FsOp }> {
  const res = await apiFetch(`/api/sessions/${id}/fs/request`, {
    method: 'POST',
    body: JSON.stringify({ op, path: opts?.path ?? null, depth: opts?.depth ?? null }),
  });
  // 400 here is routinely "the sandbox is gone", which is a normal state for an
  // ended session rather than a bug — callers surface it as such.
  if (!res.ok) throw await toApiError(res, 'Failed to reach the session sandbox');
  return res.json();
}

// ---------------------------------------------------------------------------
// Identity and teams
// ---------------------------------------------------------------------------

export interface MeTeam { id: string; name: string; slug: string; role: string }

export interface Me {
  principalId: string;
  displayName: string;
  email?: string | null;
  tenant: { id: string; name: string; slug: string; mode: string; status: string };
  teams: MeTeam[];
  roles: string[];
  capabilities: string[];
}

/**
 * Preferences for the signed-in person. `sessionAutoPush` is deliberately tri-state:
 * `null` means "no explicit choice", which resolves to `defaultSessionAutoPush` — the deployment
 * default. Collapsing null to false would silently record a choice the user never made.
 */
export interface UserPreferences {
  sessionAutoPush: boolean | null;
  defaultSessionAutoPush: boolean;
}

export async function fetchPreferences(): Promise<UserPreferences> {
  const res = await apiFetch('/api/me/preferences');
  if (!res.ok) throw await toApiError(res, 'Failed to load preferences');
  return res.json();
}

export async function savePreferences(prefs: { sessionAutoPush: boolean | null }): Promise<UserPreferences> {
  const res = await apiFetch('/api/me/preferences', {
    method: 'PUT',
    body: JSON.stringify(prefs),
  });
  if (!res.ok) throw await toApiError(res, 'Failed to save preferences');
  return res.json();
}

export async function fetchMe(): Promise<Me> {
  const res = await apiFetch('/api/me');
  if (!res.ok) throw await toApiError(res, 'Failed to load identity');
  return res.json();
}

export interface Team { id: string; name: string; slug: string; createdAt: string }

export interface TeamMember {
  principalId: string;
  role: string;
  createdAt: string;
  displayName: string;
  /** user | agent | system — lets a picker separate colleagues from bots. */
  kind: string;
  email?: string | null;
}

export async function fetchTeams(): Promise<Team[]> {
  const res = await apiFetch('/api/teams');
  if (!res.ok) throw await toApiError(res, 'Failed to load teams');
  return res.json();
}

export async function fetchTeamMembers(teamId: string): Promise<TeamMember[]> {
  const res = await apiFetch(`/api/teams/${teamId}/members`);
  if (!res.ok) throw await toApiError(res, 'Failed to load team members');
  return res.json();
}

export async function addTeamMember(teamId: string, principalId: string, role: string): Promise<TeamMember> {
  const res = await apiFetch(`/api/teams/${teamId}/members`, {
    method: 'POST',
    body: JSON.stringify({ principalId, role }),
  });
  if (!res.ok) throw await toApiError(res, 'Failed to add member');
  return res.json();
}

export async function removeTeamMember(teamId: string, principalId: string): Promise<void> {
  const res = await apiFetch(`/api/teams/${teamId}/members/${principalId}`, { method: 'DELETE' });
  // 409 is the last-owner refusal: nothing above a team can restore one, so it is not removable.
  if (!res.ok) throw await toApiError(res, 'Failed to remove member');
}

// ---------------------------------------------------------------------------
// Global Events Feed
// ---------------------------------------------------------------------------

export interface JobEventDto {
  id: string;
  jobId: string;
  eventType: string;
  data: string;  // raw JSON string
  createdAt: string;

  // In some backends, the server may return a different shape (e.g. eventType vs type).
  // Keep this interface minimal and tolerant; callers should defensively parse evt.data.
}

export async function fetchJobEventLog(jobId: string): Promise<JobEventDto[]> {
  const res = await apiFetch(`/api/jobs/${jobId}/event-log`);
  if (!res.ok) throw await toApiError(res, 'Failed to load event log');
  return res.json();
}

export async function fetchEvents(params?: {
  jobId?: string;
  eventType?: string;
  since?: string;
  limit?: number;
}): Promise<JobEventDto[]> {
  const qs = new URLSearchParams();
  if (params?.jobId) qs.set('jobId', params.jobId);
  if (params?.eventType) qs.set('eventType', params.eventType);
  if (params?.since) qs.set('since', params.since);
  if (params?.limit) qs.set('limit', String(params.limit));
  const res = await apiFetch(`/api/events${qs.toString() ? '?' + qs : ''}`);
  if (!res.ok) throw await toApiError(res, 'Failed to load events');
  return res.json();
}

// ---------------------------------------------------------------------------
// Steer
// ---------------------------------------------------------------------------

export async function steerJob(jobId: string, text: string): Promise<void> {
  const res = await apiFetch(`/api/jobs/${jobId}/steer`, {
    method: 'POST',
    body: JSON.stringify({ text }),
  });
  // Steering a job you may only read is a 403. Swallowed before, so the message
  // simply vanished and the user had no way to tell it had not been delivered.
  if (!res.ok) throw await toApiError(res, 'Failed to steer job');
}

export async function followUpJob(jobId: string, text: string): Promise<void> {
  const res = await apiFetch(`/api/jobs/${jobId}/follow-up`, {
    method: 'POST',
    body: JSON.stringify({ text }),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error || `Follow-up failed (${res.status})`);
  }
}

export type CreatePrResult = Omit<Schemas['CreatePrResponse'], 'prId'> & { prId?: number | null };

export async function createJobPr(
  jobId: string,
  opts?: { title?: string; description?: string },
): Promise<CreatePrResult> {
  const res = await apiFetch(`/api/jobs/${jobId}/pr`, {
    method: 'POST',
    body: JSON.stringify({
      // API expects CreatePrRequest? { title, description }
      title: opts?.title,
      description: opts?.description,
    }),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    const detail = err.detail || err.error || err.title;
    if (res.status === 404) {
      throw new Error('PR API not found — deploy the API with POST /api/jobs/{id}/pr (./deploy.sh --api)');
    }
    if (res.status === 400 && detail) {
      throw new Error(detail);
    }
    throw new Error(detail || `PR creation failed (HTTP ${res.status})`);
  }
  return res.json();
}
