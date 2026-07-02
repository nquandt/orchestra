import { getAccessToken } from '../auth/msalConfig';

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

export interface Job {
  id: string;
  projectId: string;
  taskId?: string | null;
  repoUrl: string;
  branch: string;
  prompt: string;
  model: string;
  status: string;
  containerId?: string;
  credentialName?: string;
  createdAt: string;
  startedAt?: string;
  completedAt?: string;
  errorMessage?: string;
  resultSummary?: string;

  // Git metadata
  workBranch?: string;
  gitCommitSha?: string;

  // PR metadata
  prUrl?: string;
  prDescription?: string;

  isArchived?: boolean;
}

export interface Model {
  id: string;
  name: string;
  provider: string;
}

export const DEFAULT_MODEL = 'gpt-5.4-nano';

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

export interface AgentTask {
  id: string;
  projectId?: string | null;
  parentId?: string | null;
  title: string;
  description: string;
  status: TaskStatus;
  priority: number;
  assignedJobId?: string | null;
  roleId?: string | null;
  mode: string;
  dependencyIds?: string | null;
  dependencyRule: string;
  resultSummary?: string | null;
  resultArtifacts?: string | null;
  sessionId?: string | null;
  gitBranch?: string | null;
  createdBy: string;
  createdAt: string;
  startedAt?: string | null;
  completedAt?: string | null;
  childrenCount?: number;
  sourceJob?: TaskSourceJob | null;
  assignedJob?: TaskAssignedJob | null;
}

export interface TaskAssignedJob {
  id: string;
  status: string;
  prUrl?: string | null;
  prId?: number | null;
  prStatus?: string | null;
  prProvider?: string | null;
}

export interface TaskSourceJob {
  id: string;
  model: string;
  status: string;
  promptPreview: string;
}

export interface CreateTaskRequest {
  title: string;
  description: string;
  projectId?: string;
  parentId?: string;
  roleId?: string;
  mode?: string;
  priority?: number;
  dependencyIds?: string;
}

export interface UpdateTaskRequest {
  title?: string;
  status?: TaskStatus;
  description?: string;
  roleId?: string;
  mode?: string;
  priority?: number;
  assignedJobId?: string;
}

export interface Project {
  id: string;
  name: string;
  repoUrl: string;
  branch: string;
  defaultModel: string;
  defaultMode: string;
  createdAt: string;
}

export async function fetchProjects(): Promise<Project[]> {
  const res = await apiFetch('/api/projects');
  if (!res.ok) return [];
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

export interface CreatePrResult {
  url: string;
  prId?: number;
  provider?: string;
  existing?: boolean;
}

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
