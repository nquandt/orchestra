import { useEffect, useState, type ReactNode } from "react";
import { allows, type LeadThread, type Project } from "@orchestra/orchestra-contract";
import { EmptyState, ErrorState, LoadingState } from "@orchestra/ui-session/components/app-state.tsx";
import { Button } from "@orchestra/ui-session/components/ui/button.tsx";
import type { OrchestraApi } from "./api.ts";
import { go } from "./route.ts";

function threadNeedsYou(thread: LeadThread): boolean {
  return thread.openRequests.length > 0 || thread.children.some((child) => child.state === "proposed" || child.openRequests.length > 0);
}

export function OrchestraProjectLeadEntry({ project, threads, active, currentUserId }: { project: Pick<Project, "id" | "name">; threads: readonly LeadThread[]; active: boolean; currentUserId: string | null }) {
  const owned = threads.filter((thread) => thread.ownerUserId === currentUserId);
  const needsYou = owned.filter(threadNeedsYou).length;
  const failed = owned.some((thread) => thread.children.some((child) => child.state === "failed"));
  const running = owned.some((thread) => thread.state === "open" || thread.state === "starting");
  const status = needsYou > 0 ? "Needs you" : failed ? "Failed" : running ? "Running" : "Idle";
  const dot = needsYou > 0 ? "bg-amber-500" : failed ? "bg-danger" : running ? "bg-emerald-500" : "bg-muted-foreground";
  return (
    <a href={`#/projects/${encodeURIComponent(project.id)}/chats`} aria-current={active ? "page" : undefined}
      aria-label={`${project.name} Chats, ${needsYou} need you`} className={`flex min-h-10 items-center gap-2 rounded-lg px-2.5 py-2 text-[13px] hover:bg-accent ${active ? "bg-accent font-medium" : ""}`}>
      <span className={`size-2 shrink-0 rounded-full ${dot}`} aria-label={status} title={status} />
      <span className="min-w-0 flex-1 truncate">{project.name} · Chats</span>
      <span className="shrink-0 text-[11px] text-muted-foreground">{threads.length} · {needsYou} need you</span>
    </a>
  );
}

export function OrchestraSessionList({ api, projects, wide, mobileBrand, activeLeadProjectId }: {
  api: OrchestraApi;
  projects: Project[] | null;
  wide: boolean;
  mobileBrand?: ReactNode;
  activeLeadProjectId?: string;
}) {
  const [currentUserId, setCurrentUserId] = useState<string | null>(null);
  const [leadThreads, setLeadThreads] = useState<Map<string, LeadThread[]>>(new Map());
  const [loadError, setLoadError] = useState<string | null>(null);
  const [choosingProject, setChoosingProject] = useState(false);

  useEffect(() => {
    let live = true;
    if (!projects) return () => { live = false; };
    const load = async () => {
      try {
        const [me, entries] = await Promise.all([
          api.me(),
          Promise.all(projects.filter((project) => project.state === "active").map(async (project): Promise<[string, LeadThread[]]> => {
            try { return [project.id, await api.leadThreads(project.id, "all")]; }
            catch { return [project.id, []]; }
          })),
        ]);
        if (live) {
          setCurrentUserId(me.id);
          setLeadThreads(new Map(entries));
          setLoadError(null);
        }
      } catch {
        if (live) setLoadError("The chat list did not load.");
      }
    };
    void load();
    const timer = setInterval(() => void load(), 30_000);
    return () => { live = false; clearInterval(timer); };
  }, [api, projects]);

  const activeProjects = projects?.filter((project) => project.state === "active") ?? [];
  const writableProjects = activeProjects.filter((project) => allows(project.role, "write"));
  const orderedProjects = [...activeProjects].sort((a, b) => {
    const aThreads = leadThreads.get(a.id) ?? [];
    const bThreads = leadThreads.get(b.id) ?? [];
    const aWaiting = aThreads.some((thread) => thread.ownerUserId === currentUserId && threadNeedsYou(thread));
    const bWaiting = bThreads.some((thread) => thread.ownerUserId === currentUserId && threadNeedsYou(thread));
    if (aWaiting !== bWaiting) return aWaiting ? -1 : 1;
    const aLast = Math.max(0, ...aThreads.map((thread) => Date.parse(thread.lastActivityAt)));
    const bLast = Math.max(0, ...bThreads.map((thread) => Date.parse(thread.lastActivityAt)));
    return bLast - aLast || a.name.localeCompare(b.name);
  });

  const newChat = () => {
    if (writableProjects.length === 1) {
      go({ page: "project", id: writableProjects[0]!.id, tab: "chats" });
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
              onClick={() => { setChoosingProject(false); go({ page: "project", id: project.id, tab: "chats" }); }}>{project.name}</button>
          ))}
        </div>
      )}
      <div className="scrollbar-thin min-h-0 flex-1 space-y-1 overflow-y-auto bg-muted/40 p-3">
        {loadError && <ErrorState>{loadError}</ErrorState>}
        {!projects && !loadError && <LoadingState label="Loading projects…" />}
        {projects && activeProjects.length === 0 && <EmptyState>No active projects yet.</EmptyState>}
        {projects && activeProjects.length > 0 && orderedProjects.map((project) => (
          <OrchestraProjectLeadEntry key={project.id} project={project} threads={leadThreads.get(project.id) ?? []}
            active={project.id === activeLeadProjectId} currentUserId={currentUserId} />
        ))}
      </div>
    </div>
  );
}
