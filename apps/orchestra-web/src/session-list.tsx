import { useEffect, useState, type ReactNode } from "react";
import { allows, type LeadThread, type Project } from "@orchestra/orchestra-contract";
import { EmptyState, ErrorState, LoadingState } from "@orchestra/ui-session/components/app-state.tsx";
import { Button } from "@orchestra/ui-session/components/ui/button.tsx";
import { relTime } from "@orchestra/ui-session/lib/utils.ts";
import type { OrchestraApi } from "./api.ts";
import { leadThreadStatus, orderLeadThreads, type LeadThreadStatus } from "./session-list-model.ts";

const STATUS_DOT: Record<LeadThreadStatus, string> = {
  "Needs you": "bg-amber-500",
  Failed: "bg-danger",
  Running: "bg-emerald-500",
  Idle: "bg-muted-foreground",
};

export function OrchestraLeadThreadEntry({ thread, projectName, active }: { thread: LeadThread; projectName: string; active: boolean }) {
  const status = leadThreadStatus(thread);
  const timestamp = Date.parse(thread.lastActivityAt);
  const activityTime = Number.isFinite(timestamp) ? relTime(timestamp) : thread.lastActivityAt;
  return (
    <li className="min-w-0">
      <a href={`#/projects/${encodeURIComponent(thread.projectId)}/lead/${encodeURIComponent(thread.id)}`}
        aria-current={active ? "page" : undefined}
        className={`block min-w-0 rounded-lg px-2.5 py-2 hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${active ? "bg-accent" : ""}`}>
        <div className="flex min-w-0 items-center gap-2">
          <span aria-label={status} title={status} className={`size-2 shrink-0 rounded-full ${STATUS_DOT[status]}`} />
          <span className="min-w-0 flex-1 truncate text-sm font-medium">{thread.title}</span>
          <time className="shrink-0 text-[11px] text-muted-foreground" dateTime={thread.lastActivityAt}>{activityTime}</time>
        </div>
        <p className="mt-1 truncate pl-4 text-[11px] text-muted-foreground">{projectName}</p>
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
  onNewChat: (projectId: string) => void;
}) {
  const [leadThreads, setLeadThreads] = useState<Map<string, LeadThread[]>>(new Map());
  const [loaded, setLoaded] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [choosingProject, setChoosingProject] = useState(false);

  useEffect(() => {
    let live = true;
    if (!projects) return () => { live = false; };
    const activeProjects = projects.filter((project) => project.state === "active");
    setLoaded(false);
    const load = async () => {
      const results = await Promise.all(activeProjects.map(async (project) => {
        try {
          return { projectId: project.id, threads: await api.leadThreads(project.id, "me"), failed: false };
        } catch {
          return { projectId: project.id, threads: [], failed: true };
        }
      }));
      if (!live) return;
      setLeadThreads(new Map(results.map(({ projectId, threads }) => [projectId, threads])));
      setLoadError(results.some(({ failed }) => failed) ? "The chat list did not load." : null);
      setLoaded(true);
    };
    void load();
    const timer = setInterval(() => void load(), 30_000);
    return () => { live = false; clearInterval(timer); };
  }, [api, projects]);

  const activeProjects = projects?.filter((project) => project.state === "active") ?? [];
  const writableProjects = activeProjects.filter((project) => allows(project.role, "write"));
  const projectById = new Map(activeProjects.map((project) => [project.id, project]));
  const orderedThreads = orderLeadThreads(activeProjects.flatMap((project) => leadThreads.get(project.id) ?? []));

  const newChat = () => {
    if (writableProjects.length === 1) {
      onNewChat(writableProjects[0]!.id);
    } else if (writableProjects.length > 1) {
      setChoosingProject((open) => !open);
    }
  };

  return (
    <div className="flex h-full min-h-0 flex-col">
      <header className="flex min-h-12 shrink-0 items-center gap-2 px-3">
        {!wide && (mobileBrand ?? <span className="size-7" />)}
        <h1 className="text-sm font-semibold">Chats</h1>
        <Button type="button" variant="default" size="sm" className="ml-auto" onClick={newChat} disabled={writableProjects.length === 0}>New chat</Button>
      </header>
      {choosingProject && (
        <div className="shrink-0 space-y-1 border-y px-3 py-2" role="group" aria-label="Choose a project for the new chat">
          <p className="px-2 text-xs text-muted-foreground">Choose a project</p>
          {writableProjects.map((project) => (
            <button key={project.id} type="button" className="flex min-h-10 w-full items-center rounded-md px-2 text-left text-sm hover:bg-accent"
              onClick={() => { setChoosingProject(false); onNewChat(project.id); }}>{project.name}</button>
          ))}
        </div>
      )}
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
                active={thread.projectId === activeLeadProjectId && thread.id === activeLeadThreadId} />
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
