import { getAccessToken } from '../auth/msalConfig';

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
}

export interface Model {
  id: string;
  name: string;
  provider: string;
}

// ---------------------------------------------------------------------------
// Jobs
// ---------------------------------------------------------------------------

export async function fetchJobs(): Promise<Job[]> {
  const res = await apiFetch('/api/jobs');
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

export type TaskStatus = 'Pending' | 'Ready' | 'Assigned' | 'WaitingHuman' | 'Completed' | 'Failed' | 'Cancelled';

export interface AgentTask {
  id: string;
  projectId: string;
  parentId?: string;
  title: string;
  description: string;
  status: TaskStatus;
  priority: number;
  assignedJobId?: string;
  roleId?: string;
  mode: string;
  dependencyIds?: string;
  dependencyRule: string;
  resultSummary?: string;
  resultArtifacts?: string;
  sessionId?: string;
  gitBranch?: string;
  createdBy: string;
  createdAt: string;
  startedAt?: string;
  completedAt?: string;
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

export async function fetchTask(id: string): Promise<AgentTask> {
  const res = await apiFetch(`/api/tasks/${id}`);
  return res.json();
}

export async function createTask(req: CreateTaskRequest): Promise<AgentTask> {
  const res = await apiFetch('/api/tasks', {
    method: 'POST',
    body: JSON.stringify(req),
  });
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

// ---------------------------------------------------------------------------
// Global Events Feed
// ---------------------------------------------------------------------------

export interface JobEventDto {
  id: string;
  jobId: string;
  eventType: string;
  data: string;  // raw JSON string
  createdAt: string;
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
