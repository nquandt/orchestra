import { useQuery, type UseQueryOptions } from '@tanstack/react-query';
import { POLL_MS } from '../lib/queryClient';
import {
  fetchCredentials,
  fetchJob,
  fetchJobs,
  fetchMe,
  fetchModels,
  fetchHarnesses,
  fetchProjects,
  fetchRepos,
  fetchSession,
  fetchSessions,
  fetchTasks,
  type Job,
  type Session,
} from '../services/api';

/**
 * Query keys, in one place so an invalidation cannot miss a consumer by
 * mistyping a key that was written out at the call site.
 */
export const qk = {
  me: ['me'] as const,
  sessions: ['sessions'] as const,
  session: (id: string) => ['session', id] as const,
  jobs: (includeArchived: boolean) => ['jobs', { includeArchived }] as const,
  job: (id: string) => ['job', id] as const,
  tasks: (filters?: Record<string, string | undefined>) => ['tasks', filters ?? {}] as const,
  projects: ['projects'] as const,
  repos: ['repos'] as const,
  models: ['models'] as const,
  harnesses: ['harnesses'] as const,
  credentials: ['credentials'] as const,
};

/** Options for data that is watched live. `refetchIntervalInBackground` stays false — see queryClient.ts. */
const polled = { refetchInterval: POLL_MS } as const;

/** Reference data that effectively never changes within a session. */
const static_ = { staleTime: 5 * 60_000, refetchInterval: false } as const;

export function useMe() {
  // Identity is fetched once and reused by the shell, the share picker, and any
  // capability check. It changes only when the signed-in person changes, which
  // is a reload in both auth modes.
  return useQuery({ queryKey: qk.me, queryFn: fetchMe, staleTime: Infinity, retry: false });
}

export function useSessions() {
  return useQuery({ queryKey: qk.sessions, queryFn: fetchSessions, ...polled });
}

/**
 * One session's metadata.
 *
 * `fetchSession` resolves to `null` for 404 rather than throwing, and that is
 * load-bearing: 404 means "not readable, and the API declines to say whether it
 * exists" (ADR-18 decision 4). A null result must be rendered as *not found* —
 * never as "no permission", which would re-leak exactly what the 404 hides.
 */
export function useSession(id: string, options?: Partial<UseQueryOptions<Session | null>>) {
  return useQuery({
    queryKey: qk.session(id),
    queryFn: () => fetchSession(id),
    ...polled,
    ...options,
  });
}

export function useJobs(includeArchived: boolean) {
  return useQuery({
    queryKey: qk.jobs(includeArchived),
    queryFn: () => fetchJobs({ includeArchived }),
    ...polled,
  });
}

export function useJob(id: string, options?: Partial<UseQueryOptions<Job>>) {
  return useQuery({ queryKey: qk.job(id), queryFn: () => fetchJob(id), ...polled, ...options });
}

export function useTasks(filters?: { projectId?: string; status?: string; roleId?: string }) {
  return useQuery({ queryKey: qk.tasks(filters), queryFn: () => fetchTasks(filters), ...polled });
}

export function useProjects() {
  return useQuery({ queryKey: qk.projects, queryFn: fetchProjects, ...static_ });
}

export function useRepos() {
  return useQuery({ queryKey: qk.repos, queryFn: fetchRepos, ...static_ });
}

export function useModels() {
  return useQuery({ queryKey: qk.models, queryFn: fetchModels, ...static_ });
}

/** What this deployment can run. Static: the registry is a code change, not a row. */
export function useHarnesses() {
  return useQuery({ queryKey: qk.harnesses, queryFn: fetchHarnesses, ...static_ });
}

export function useCredentials() {
  return useQuery({ queryKey: qk.credentials, queryFn: fetchCredentials, ...static_ });
}
