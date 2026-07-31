import { getAccessToken } from '../auth/msalConfig';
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

  const authHeader: Record<string, string> = token
    ? { Authorization: `Bearer ${token}` }
    : {};

  return fetch(`${API_BASE}${path}`, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...authHeader,
      ...(init?.headers as Record<string, string> | undefined),
    },
  });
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
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.detail || err.error || err.title || `Failed to load jobs (${res.status})`);
  }
  return res.json();
}

export async function fetchJob(id: string): Promise<Job> {
  const res = await apiFetch(`/api/jobs/${id}`);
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
  return res.json();
}

export async function cancelJob(id: string): Promise<void> {
  await apiFetch(`/api/jobs/${id}`, { method: 'DELETE' });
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
  return res.json();
}

// ---------------------------------------------------------------------------
// HITL
// ---------------------------------------------------------------------------

export async function sendHitlResponse(jobId: string, payload: unknown): Promise<void> {
  await apiFetch(`/api/jobs/${jobId}/hitl/respond`, {
    method: 'POST',
    body: JSON.stringify({ payload }),
  });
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
  if (!res.ok) return [];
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
  if (!res.ok) return [];
  return res.json();
}

/** Total cost/tokens across every job in this project (rolled up from all its tasks). */
export async function fetchProjectUsage(id: string): Promise<JobUsageTotals> {
  const res = await apiFetch(`/api/projects/${id}/usage`);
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
  if (!res.ok) return [];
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
  if (!res.ok) return [];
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
  return res.json();
}

/** Total cost/tokens across every job (session) this task has run, past and present. */
export async function fetchTaskUsage(id: string): Promise<JobUsageTotals> {
  const res = await apiFetch(`/api/tasks/${id}/usage`);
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
  await apiFetch(`/api/tasks/${id}/complete`, {
    method: 'POST',
    body: JSON.stringify({ summary, artifacts }),
  });
}

export async function failTask(id: string, reason: string, severity: string): Promise<void> {
  await apiFetch(`/api/tasks/${id}/fail`, {
    method: 'POST',
    body: JSON.stringify({ reason, severity }),
  });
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
  if (!res.ok) return [];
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
export async function endSession(id: string): Promise<void> {
  const res = await apiFetch(`/api/sessions/${id}`, { method: 'DELETE' });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.detail || err.error || `Failed to end session (${res.status})`);
  }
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
  if (!res.ok) return [];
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
  if (!res.ok) return [];
  return res.json();
}

// ---------------------------------------------------------------------------
// Steer
// ---------------------------------------------------------------------------

export async function steerJob(jobId: string, text: string): Promise<void> {
  await apiFetch(`/api/jobs/${jobId}/steer`, {
    method: 'POST',
    body: JSON.stringify({ text }),
  });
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
