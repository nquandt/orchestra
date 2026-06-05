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
