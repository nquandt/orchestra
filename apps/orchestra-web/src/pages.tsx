import { Suspense, lazy, useEffect, useRef, useState, type FormEvent } from "react";
import { useQuery } from "@tanstack/react-query";
import { ArrowLeft } from "lucide-react";
import { Badge } from "@orchestra/ui-session/components/ui/badge.tsx";
import { EmptyState } from "@orchestra/ui-session/components/app-state.tsx";
import { Button } from "@orchestra/ui-session/components/ui/button.tsx";
import { Input } from "@orchestra/ui-session/components/ui/input.tsx";
import { PageHeader } from "@orchestra/ui-session/components/settings-page.tsx";
import { relTime } from "@orchestra/ui-session/lib/utils.ts";
import { describe, type OrchestraApi } from "./api.ts";
import { go } from "./route.ts";
import { PROJECT_TABS, projectTabsFor, type ProjectTabId, DEFAULT_PROJECT_TAB } from "./project-tabs.tsx";
import { LeadProjectPage } from "./lead.tsx";
import type { CurrentWorkItemChange } from "./item-page.tsx";
import { DelayedPending, Problem } from "./pending.tsx";
import { ProjectThreadList, type ThreadListContext } from "./thread-list.tsx";
import { projectQuery, projectsQuery, useCreateProject } from "./queries.ts";
import { usePreferences } from "./use-preferences.ts";

// The large parts load as their own chunks, on the first open (or a hover of their link).
const WorkBoard = lazy(() => import("./work-board.tsx").then((module) => ({ default: module.WorkBoard })));
const ProjectSettings = lazy(() => import("./project-settings.tsx").then((module) => ({ default: module.ProjectSettings })));
const ProjectOverview = lazy(() => import("./project-overview.tsx").then((module) => ({ default: module.ProjectOverview })));
export const ItemPage = lazy(() => import("./item-page.tsx").then((module) => ({ default: module.ItemPage })));
export const SettingsPage = lazy(() => import("./settings.tsx").then((module) => ({ default: module.SettingsPage })));
export const InboxPage = lazy(() => import("./inbox.tsx").then((module) => ({ default: module.InboxPage })));
export const StartPage = lazy(() => import("./start-page.tsx").then((module) => ({ default: module.StartPage })));
export const MyThreadsPage = lazy(() => import("./my-threads.tsx").then((module) => ({ default: module.MyThreadsPage })));

export function ProjectsPage({ api, focusNewProjectRequest = null, onNewProjectFocusHandled }: {
  api: OrchestraApi;
  focusNewProjectRequest?: number | null;
  onNewProjectFocusHandled?: (request: number) => void;
}) {
  const archived = useQuery(projectsQuery(api, "archived"));
  const projects = archived.data;
  const error = archived.error ? describe(archived.error) : null;
  const createProject = useCreateProject(api);
  const [name, setName] = useState("");
  const busy = createProject.isPending;
  const [createError, setCreateError] = useState<string | null>(null);
  const projectNameRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (focusNewProjectRequest === null) return;
    projectNameRef.current?.focus();
    onNewProjectFocusHandled?.(focusNewProjectRequest);
  }, [focusNewProjectRequest, onNewProjectFocusHandled]);

  const create = async (event: FormEvent) => {
    event.preventDefault();
    try {
      const project = await createProject.mutateAsync(name.trim());
      setName("");
      setCreateError(null);
      go({ page: "project", id: project.id });
    } catch (e) {
      setCreateError(describe(e));
    }
  };

  return (
    <div className="flex flex-col gap-6">
      <PageHeader title="Projects" back={<a href="#/" aria-label="Back to the start page" className="flex size-10 items-center justify-center rounded-md hover:bg-accent"><ArrowLeft className="size-5" /></a>} />
      <section className="flex flex-col gap-2">
        <h2 className="text-sm font-semibold">New project</h2>
        <form onSubmit={create} className="flex gap-2">
          <Input ref={projectNameRef} aria-label="Project name" placeholder="New project name" maxLength={80} value={name} onChange={(e) => setName(e.target.value)} />
          <Button type="submit" variant="default" disabled={busy || !name.trim()}>Create</Button>
        </form>
        <Problem message={createError} />
      </section>
      <section className="flex flex-col gap-2">
        <h2 className="text-sm font-semibold">Archived projects</h2>
        <Problem message={error} />
        {projects && projects.length === 0 && <EmptyState>No archived projects.</EmptyState>}
        <ul className="divide-y rounded-md border">
          {projects?.map((project) => <li key={project.id}>
            <a href={`#/projects/${encodeURIComponent(project.id)}`} className="flex min-h-11 items-center gap-3 px-3 py-2.5 hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
              <span className="min-w-0 flex-1 truncate font-medium">{project.name}</span>
              <Badge tone={project.role === "owner" ? "info" : "outline"}>{project.role}</Badge>
              <span className="w-24 text-right text-xs text-muted-foreground">{relTime(Date.parse(project.updatedAt))}</span>
            </a>
          </li>)}
        </ul>
      </section>
    </div>
  );
}

export function ProjectPage({ api, id, tab = DEFAULT_PROJECT_TAB, item = null, personId, threads, focusComposerRequest = null, onComposerFocusHandled, onNewWorkItem, onFocusedWorkItemChange }: {
  api: OrchestraApi;
  id: string;
  tab?: ProjectTabId;
  /** Work: the item of the flyout. */
  item?: string | null;
  personId: string;
  /** The thread rows of the Threads tab (the sidebar data of the shell). */
  threads?: ThreadListContext;
  focusComposerRequest?: number | null;
  onComposerFocusHandled?: (request: number) => void;
  /** Open the New work item dialog in this project. */
  onNewWorkItem?: (projectId: string, status: "proposed" | "ready" | null) => void;
  onFocusedWorkItemChange: CurrentWorkItemChange;
}) {
  const project = useQuery(projectQuery(api, id));
  const density = usePreferences(api, id).preferences.density;
  const back = <a href="#/projects" aria-label="Back to projects" className="flex size-10 items-center justify-center rounded-md hover:bg-accent"><ArrowLeft className="size-5" /></a>;

  const p = project.data;
  if (project.error && !p) {
    return (
      <div className="flex flex-col gap-3">
        <PageHeader title="Project" back={back} />
        <Problem message={describe(project.error)} />
      </div>
    );
  }
  if (!p) return <DelayedPending label="Loading…" />;
  const activeTab = PROJECT_TABS.find((candidate) => candidate.id === tab) ?? PROJECT_TABS[0]!;
  const content = {
    overview: <Suspense fallback={<DelayedPending label="Loading the overview…" />}><ProjectOverview api={api} project={p} /></Suspense>,
    threads: <LeadProjectPage api={api} project={p} focusComposerRequest={focusComposerRequest} onComposerFocusHandled={onComposerFocusHandled}
      threadList={threads && <ProjectThreadList projectId={p.id} context={threads} density={density} />} />,
    work: <Suspense fallback={<DelayedPending label="Loading the board…" />}><WorkBoard key={personId} api={api} project={p} personId={personId} flyoutItemId={item}
      onNewWorkItem={onNewWorkItem && ((status) => onNewWorkItem(p.id, status))} onFocusedWorkItemChange={onFocusedWorkItemChange} /></Suspense>,
    settings: <Suspense fallback={<DelayedPending label="Loading settings…" />}><ProjectSettings api={api} project={p} /></Suspense>,
  };

  return (
    <div className={activeTab.id === "threads" ? "flex h-full min-h-0 flex-col gap-4" : "flex flex-col gap-4"}>
      <PageHeader title={p.name} sub={`${p.state} · you: ${p.role}`} back={back} />
      <nav aria-label={`${p.name} project sections`} role="tablist" className="flex min-w-0 gap-1 overflow-x-auto border-b">
        {projectTabsFor(p).map((projectTab) => (
          <a key={projectTab.id} href={`#/projects/${encodeURIComponent(id)}/${projectTab.id}`} role="tab" aria-selected={projectTab.id === activeTab.id}
            className={`flex min-h-11 shrink-0 items-center border-b-2 px-3 text-sm ${projectTab.id === activeTab.id ? "border-foreground font-medium" : "border-transparent text-muted-foreground hover:text-foreground"}`}>
            {projectTab.label}
          </a>
        ))}
      </nav>
      {activeTab.render({ api, project: p, content })}
    </div>
  );
}
