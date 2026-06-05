const API_BASE = '';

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

export async function fetchJobs(): Promise<Job[]> {
  const res = await fetch(`${API_BASE}/api/jobs`);
  return res.json();
}

export async function fetchJob(id: string): Promise<Job> {
  const res = await fetch(`${API_BASE}/api/jobs/${id}`);
  return res.json();
}

export async function createJob(req: {
  repoUrl: string;
  prompt: string;
  branch?: string;
  model?: string;
  credentialName?: string;
}): Promise<Job> {
  const res = await fetch(`${API_BASE}/api/jobs`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(req),
  });
  return res.json();
}

export async function cancelJob(id: string): Promise<void> {
  await fetch(`${API_BASE}/api/jobs/${id}`, { method: 'DELETE' });
}

export async function fetchModels(): Promise<Model[]> {
  const res = await fetch(`${API_BASE}/api/models`);
  return res.json();
}

export function subscribeToEvents(jobId: string, onEvent: (data: any) => void): () => void {
  const es = new EventSource(`${API_BASE}/api/jobs/${jobId}/events`);
  es.onmessage = (e) => {
    try {
      onEvent(JSON.parse(e.data));
    } catch {
      onEvent({ raw: e.data });
    }
  };
  es.onerror = () => {
    // Will auto-reconnect
  };
  return () => es.close();
}

export async function sendHitlResponse(jobId: string, payload: any): Promise<void> {
  await fetch(`${API_BASE}/api/jobs/${jobId}/hitl/respond`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ payload }),
  });
}

// --- Credentials ---

export interface GitCredentialInfo {
  name: string;
  type: string;
}

export async function fetchCredentials(): Promise<GitCredentialInfo[]> {
  const res = await fetch(`${API_BASE}/api/credentials`);
  if (!res.ok) return [];
  return res.json();
}

// --- Tasks ---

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
  const res = await fetch(`${API_BASE}/api/tasks${qs ? `?${qs}` : ''}`);
  if (!res.ok) return [];
  return res.json();
}

export async function fetchTask(id: string): Promise<AgentTask> {
  const res = await fetch(`${API_BASE}/api/tasks/${id}`);
  return res.json();
}

export async function createTask(req: CreateTaskRequest): Promise<AgentTask> {
  const res = await fetch(`${API_BASE}/api/tasks`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(req),
  });
  return res.json();
}

export async function completeTask(id: string, summary: string, artifacts?: string[]): Promise<void> {
  await fetch(`${API_BASE}/api/tasks/${id}/complete`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ summary, artifacts }),
  });
}

export async function failTask(id: string, reason: string, severity: string): Promise<void> {
  await fetch(`${API_BASE}/api/tasks/${id}/fail`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ reason, severity }),
  });
}

// --- Global Events Feed ---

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
  const res = await fetch(`${API_BASE}/api/events${qs.toString() ? '?' + qs : ''}`);
  if (!res.ok) return [];
  return res.json();
}

export function subscribeToAllEvents(onEvent: (evt: JobEventDto) => void): () => void {
  const es = new EventSource(`${API_BASE}/api/events/stream`);
  es.onmessage = (e) => {
    try { onEvent(JSON.parse(e.data)); } catch {}
  };
  return () => es.close();
}

export async function steerJob(jobId: string, text: string): Promise<void> {
  await fetch(`${API_BASE}/api/jobs/${jobId}/steer`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text }),
  });
}
