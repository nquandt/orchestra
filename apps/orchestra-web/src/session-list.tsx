import { useCallback, useEffect, useState } from "react";
import { allows, type Project } from "@orchestra/orchestra-contract";
import { SessionListPane, type ListSearch, type SessionProjectGroup } from "@orchestra/ui-session/components/session-list.tsx";
import type { ReactNode } from "react";
import { go } from "./route.ts";
import type { OrchestraApi } from "./api.ts";
import type { LeadThread } from "@orchestra/orchestra-contract";

export function OrchestraProjectLeadEntry({ project, threads, active, currentUserId }: { project: SessionProjectGroup; threads: readonly LeadThread[]; active: boolean; currentUserId: string | null }) {
  const owned = threads.filter((thread) => thread.ownerUserId === currentUserId);
  const needsYou = owned.reduce((total, thread) => total + thread.children.filter((child) => child.state === "proposed").length, 0);
  const failed = owned.some((thread) => thread.children.some((child) => child.state === "failed"));
  const running = owned.some((thread) => thread.state === "open");
  const status = needsYou > 0 ? "Needs you" : failed ? "Failed" : running ? "Running" : "Idle";
  const dot = needsYou > 0 ? "bg-amber-500" : failed ? "bg-danger" : running ? "bg-emerald-500" : "bg-muted-foreground";
  return (
    <a href={`#/projects/${encodeURIComponent(project.id)}/lead`} aria-current={active ? "page" : undefined}
      aria-label={`${project.name} Lead, ${needsYou} need you`} className={`flex min-h-10 items-center gap-2 rounded-lg px-2.5 py-2 text-[13px] hover:bg-accent ${active ? "bg-accent font-medium" : ""}`}>
      <span className={`size-2 shrink-0 rounded-full ${dot}`} aria-label={status} title={status} />
      <span className="min-w-0 flex-1 truncate">{project.name} · Lead</span>
      <span className="shrink-0 text-[11px] text-muted-foreground">{needsYou} need you</span>
    </a>
  );
}

export function OrchestraSessionList({ api, projects, activeId, wide, mobileBrand, showLeadEntries = false, activeLeadProjectId }: {
  api: OrchestraApi;
  projects: Project[] | null;
  activeId?: string;
  wide: boolean;
  mobileBrand?: ReactNode;
  showLeadEntries?: boolean;
  activeLeadProjectId?: string;
}) {
  const [search, setSearch] = useState<ListSearch>({});
  const [currentUserId, setCurrentUserId] = useState<string | null>(null);
  const [leadThreads, setLeadThreads] = useState<Map<string, LeadThread[]>>(new Map());
  const [workTitles, setWorkTitles] = useState<Map<string, string>>(new Map());
  useEffect(() => {
    let live = true;
    if (!projects) return () => { live = false; };
    void Promise.all(projects.map((project) => api.sessionWorkLinks(project.id))).then((groups) => {
      if (!live) return;
      const titles = new Map<string, string>();
      for (const link of groups.flat()) titles.set(link.sessionId, link.workItemTitle);
      setWorkTitles(titles);
    }, () => { if (live) setWorkTitles(new Map()); });
    return () => { live = false; };
  }, [api, projects]);
  useEffect(() => {
    let live = true;
    if (!showLeadEntries || !projects) { setLeadThreads(new Map()); setCurrentUserId(null); return; }
    const load = async () => {
      const [me, entries] = await Promise.all([
        api.me(),
        Promise.all(projects.map(async (project): Promise<[string, LeadThread[]]> => {
          try { return [project.id, await api.leadThreads(project.id, "all")]; }
          catch { return [project.id, []]; }
        })),
      ]);
      if (live) { setCurrentUserId(me.id); setLeadThreads(new Map(entries)); }
    };
    void load().catch(() => { if (live) setLeadThreads(new Map()); });
    const timer = setInterval(() => void load(), 30_000);
    return () => { live = false; clearInterval(timer); };
  }, [api, projects, showLeadEntries]);

  const groups: SessionProjectGroup[] | undefined = projects?.map((project) => ({
    id: project.id,
    name: project.name,
    canCreate: project.state === "active" && allows(project.role, "write"),
  }));
  const onSearch = useCallback((patch: Partial<ListSearch>) => setSearch((current) => ({ ...current, ...patch })), []);

  return (
    <SessionListPane
      activeId={activeId}
      search={search}
      wide={wide}
      onSearch={onSearch}
      projectGroups={groups}
      projectEntry={showLeadEntries ? (project) => <OrchestraProjectLeadEntry project={project} threads={leadThreads.get(project.id) ?? []} active={project.id === activeLeadProjectId} currentUserId={currentUserId} /> : undefined}
      headerTitle={showLeadEntries ? "Home" : "Sessions"}
      fixedGroupBy={showLeadEntries ? "project" : undefined}
      sessionSupplement={(session) => {
        const title = workTitles.get(session.id);
        return title ? <>Work: {title}</> : null;
      }}
      defaultGroupBy="project"
      groupByOptions={["project", "status"]}
      hideFilters
      newLabel="New session"
      onNewProject={(projectId) => go({ page: "session-new", projectId })}
      showNewButton={wide && (groups?.some((group) => group.canCreate) ?? false)}
      mobileBrand={mobileBrand}
    />
  );
}
