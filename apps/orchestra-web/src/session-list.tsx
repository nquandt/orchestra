import { useEffect, useRef, useState, type ReactNode } from "react";
import { allows, type LeadThread, type Project } from "@orchestra/orchestra-contract";
import { EmptyState, ErrorState, LoadingState } from "@orchestra/ui-session/components/app-state.tsx";
import { Button } from "@orchestra/ui-session/components/ui/button.tsx";
import { relTime } from "@orchestra/ui-session/lib/utils.ts";
import type { OrchestraApi } from "./api.ts";
import { DEFAULT_LEAD_THREAD_TITLE, leadThreadDisplayTitle, leadThreadStatus, orderLeadThreads, type LeadThreadStatus } from "./session-list-model.ts";

const STATUS_DOT: Record<LeadThreadStatus, string> = {
  "Needs you": "bg-amber-500",
  Failed: "bg-danger",
  Running: "bg-emerald-500",
  Idle: "bg-muted-foreground",
  "Cannot open": "bg-danger",
};

export function OrchestraLeadThreadEntry({ thread, projectName, active, unavailableSessionIds, firstMessage }: {
  thread: LeadThread;
  projectName: string;
  active: boolean;
  unavailableSessionIds: ReadonlySet<string>;
  firstMessage: string | null;
}) {
  const status = leadThreadStatus(thread, unavailableSessionIds);
  const timestamp = Date.parse(thread.lastActivityAt);
  const activityTime = Number.isFinite(timestamp) ? relTime(timestamp) : thread.lastActivityAt;
  const title = leadThreadDisplayTitle(thread.title, firstMessage);
  return (
    <li className="min-w-0">
      <a href={`#/projects/${encodeURIComponent(thread.projectId)}/lead/${encodeURIComponent(thread.id)}`}
        aria-current={active ? "page" : undefined}
        className={`block min-w-0 rounded-lg px-2.5 py-2 hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${active ? "bg-accent" : ""}`}>
        <div className="flex min-w-0 items-center gap-2">
          <span aria-label={status} title={status} className={`size-2 shrink-0 rounded-full ${STATUS_DOT[status]}`} />
          <span className="min-w-0 flex-1 truncate text-sm font-medium">{title}</span>
          <time className="shrink-0 text-[11px] text-muted-foreground" dateTime={thread.lastActivityAt}>{activityTime}</time>
        </div>
        <p className="mt-1 truncate pl-4 text-[11px] text-muted-foreground">{projectName}</p>
        {status === "Cannot open" && <p className="mt-1 truncate pl-4 text-[11px] text-danger">This chat cannot be opened</p>}
      </a>
    </li>
  );
}

export function OrchestraSessionList({ api, projects, wide, mobileBrand, activeLeadProjectId, activeLeadThreadId, onNewChat }: {
  api: OrchestraApi;
  projects: Project[] | null;
  wide: boolean;
  mobileBrand?: ReactNode;
  activeLeadProjectId?: string;
  activeLeadThreadId?: string;
  onNewChat: (projectId?: string) => void;
}) {
  const [leadThreads, setLeadThreads] = useState<Map<string, LeadThread[]>>(new Map());
  const [unavailableSessionIds, setUnavailableSessionIds] = useState<ReadonlySet<string>>(new Set());
  const [titleSummaries, setTitleSummaries] = useState<Map<string, string>>(new Map());
  const [loaded, setLoaded] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const titleCache = useRef(new Map<string, string | null>());

  useEffect(() => {
    let live = true;
    if (!projects) return () => { live = false; };
    const activeProjects = projects.filter((project) => project.state === "active");
    setLoaded(false);
    const load = async () => {
      const sandReady = await api.sandAvailable().catch(() => false);
      const results = await Promise.all(activeProjects.map(async (project) => {
        try {
          return { projectId: project.id, threads: await api.leadThreads(project.id, "me"), failed: false };
        } catch {
          return { projectId: project.id, threads: [] as LeadThread[], failed: true };
        }
      }));
      if (!live) return;
      setLeadThreads(new Map(results.map(({ projectId, threads }) => [projectId, threads])));
      setLoadError(results.some(({ failed }) => failed) ? "The chat list did not load." : null);

      const unavailable = new Set<string>();
      const summaries = new Map<string, string>();
      await Promise.all(results.map(async ({ projectId, threads, failed }) => {
        if (failed) return;
        const missingTitles = threads.filter((thread) => thread.title === DEFAULT_LEAD_THREAD_TITLE && !titleCache.current.has(thread.id));
        const titles = await Promise.all(missingTitles.map(async (thread) => {
          try {
            const transcript = await api.leadTranscript(thread.id);
            const firstUser = transcript.items.find((item) => item.kind === "user" && item.text.trim());
            const firstTool = transcript.items.find((item) => item.kind === "tool" && item.summary.trim());
            const summary = firstUser?.kind === "user" ? firstUser.text : firstTool?.kind === "tool" ? firstTool.summary : null;
            titleCache.current.set(thread.id, summary);
            return [thread.id, summary] as const;
          } catch {
            return [thread.id, null] as const;
          }
        }));
        for (const [threadId, summary] of titles) if (summary !== null) summaries.set(threadId, summary);

        if (sandReady && threads.some((thread) => thread.sessionId && thread.state !== "archived")) {
          try {
            const sessions = await api.projectSessions(projectId);
            const visible = new Set(sessions.map((session) => session.id));
            for (const thread of threads) {
              if (thread.state !== "archived" && thread.sessionId && !visible.has(thread.sessionId)) unavailable.add(thread.sessionId);
            }
          } catch { /* Session visibility is unknown unless Sand returns a list. */ }
        }
      }));
      if (!live) return;
      for (const thread of results.flatMap((result) => result.threads)) {
        if (thread.title === DEFAULT_LEAD_THREAD_TITLE && titleCache.current.has(thread.id)) {
          const summary = titleCache.current.get(thread.id);
          if (summary !== null && summary !== undefined) summaries.set(thread.id, summary);
        }
      }
      setUnavailableSessionIds(unavailable);
      setTitleSummaries(summaries);
      setLoaded(true);
    };
    void load();
    const timer = setInterval(() => void load(), 30_000);
    return () => { live = false; clearInterval(timer); };
  }, [api, projects]);

  const activeProjects = projects?.filter((project) => project.state === "active") ?? [];
  const writableProjects = activeProjects.filter((project) => allows(project.role, "write"));
  const projectById = new Map(activeProjects.map((project) => [project.id, project]));
  const orderedThreads = orderLeadThreads(activeProjects.flatMap((project) => leadThreads.get(project.id) ?? []), unavailableSessionIds);

  return (
    <div className="flex h-full min-h-0 flex-col">
      <header className="flex min-h-12 shrink-0 items-center gap-2 px-3">
        {!wide && (mobileBrand ?? <span className="size-7" />)}
        <h1 className="text-sm font-semibold">Chats</h1>
        <Button type="button" variant="default" size="sm" className="ml-auto"
          onClick={() => onNewChat(writableProjects.length === 1 ? writableProjects[0]!.id : undefined)} disabled={writableProjects.length === 0}>New chat</Button>
      </header>
      <div className="scrollbar-thin min-h-0 flex-1 space-y-1 overflow-y-auto bg-muted/40 p-3">
        {loadError && <ErrorState>{loadError}</ErrorState>}
        {!projects && !loadError && <LoadingState label="Loading projects…" />}
        {projects && activeProjects.length === 0 && <EmptyState>No active projects yet.</EmptyState>}
        {projects && activeProjects.length > 0 && !loaded && !loadError && orderedThreads.length === 0 && <LoadingState label="Loading chats…" />}
        {projects && activeProjects.length > 0 && loaded && orderedThreads.length === 0 && !loadError && <EmptyState>No chats yet.</EmptyState>}
        {orderedThreads.length > 0 && (
          <ul className="space-y-1">
            {orderedThreads.map((thread) => (
              <OrchestraLeadThreadEntry key={thread.id} thread={thread}
                projectName={projectById.get(thread.projectId)?.name ?? thread.projectId}
                active={thread.projectId === activeLeadProjectId && thread.id === activeLeadThreadId}
                unavailableSessionIds={unavailableSessionIds} firstMessage={titleSummaries.get(thread.id) ?? null} />
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
