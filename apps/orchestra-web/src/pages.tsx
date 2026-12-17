import { Suspense, lazy, useEffect, useRef, useState, type FormEvent } from "react";
import { useQuery } from "@tanstack/react-query";
import { allows, deriveProjectKey, PROJECT_KEY_PATTERN } from "@orchestra/orchestra-contract";
import { ArrowLeft } from "lucide-react";
import { Badge } from "@orchestra/ui-session/components/ui/badge.tsx";
import { EmptyState } from "@orchestra/ui-session/components/app-state.tsx";
import { Button } from "@orchestra/ui-session/components/ui/button.tsx";
import { Input } from "@orchestra/ui-session/components/ui/input.tsx";
import { PageColumn, PageHeader, QuietProjectSkeleton } from "./layout.tsx";
import { relTime } from "@orchestra/ui-session/lib/utils.ts";
import { ApiFailure, describe, type OrchestraApi } from "./api.ts";
import { go, type Route } from "./route.ts";
import type { ChatViewHandle } from "./lead.tsx";
import type { RegistryChat, RegistryCurrentChat } from "./shortcut-registry.ts";
import { ThreadPane, useThreadPane } from "./thread-pane.tsx";
import { PROJECT_TABS, projectTabsFor, type ProjectTabId, DEFAULT_PROJECT_TAB } from "./project-tabs.tsx";
import { LeadProjectPage } from "./lead.tsx";
import type { CurrentWorkItemChange } from "./item-page.tsx";
import { DelayedPending, Problem } from "./pending.tsx";
import { ProjectChrome } from "./project-chrome.tsx";
import { ProjectThreadList, type ThreadListContext } from "./thread-list.tsx";
import { projectQuery, projectsQuery, useCreateProject } from "./queries.ts";
import { usePreferences } from "./use-preferences.ts";
import { trackingModeOf, workLayout } from "./work-view-model.ts";
import { projectChromeWidth, projectTabWidth } from "./layout-model.ts";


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
  // The key follows the name until the person edits it; it cannot change after the create.
  const [keyDraft, setKeyDraft] = useState<string | null>(null);
  const key = keyDraft ?? (name.trim() ? deriveProjectKey(name) : "");
  const keyValid = PROJECT_KEY_PATTERN.test(key);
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
      const project = await createProject.mutateAsync({ name: name.trim(), key });
      setName("");
      setKeyDraft(null);
      setCreateError(null);
      go({ page: "project", id: project.id });
    } catch (e) {
      setCreateError(e instanceof ApiFailure && e.code === "name_taken" ? "Another project has this name. Choose another name."
        : e instanceof ApiFailure && e.code === "key_taken" ? "Another project has this key. Choose another key."
        : describe(e));
    }
  };

  return (
    <div className="flex flex-col">
      <PageHeader width="list" title="Projects" back={<a href="#/" aria-label="Back to the start page" className="flex size-10 items-center justify-center rounded-md hover:bg-accent"><ArrowLeft className="size-5" /></a>} />
      <PageColumn width="list" className="flex flex-col gap-8 pt-6">
        <section className="flex flex-col gap-3">
          <h2 className="type-section-title">New project</h2>
          <form onSubmit={create} className="flex max-w-reading flex-col gap-2">
            <div className="flex gap-2">
              <Input ref={projectNameRef} aria-label="Project name" placeholder="New project name" maxLength={80} value={name} onChange={(e) => { setName(e.target.value); setCreateError(null); }} />
              <Button type="submit" variant="default" disabled={busy || !name.trim() || !keyValid}>Create</Button>
            </div>
            {name.trim() && <label className="flex items-center gap-2 text-xs text-muted-foreground">
              <span className="shrink-0">Key</span>
              <Input aria-label="Project key" aria-invalid={!keyValid} className="font-mono text-xs" maxLength={40} spellCheck={false} autoCapitalize="none"
                value={key} onChange={(e) => { setKeyDraft(e.target.value); setCreateError(null); }} />
            </label>}
            {name.trim() && !keyValid && <p className="text-xs text-muted-foreground">A key starts with a lowercase letter and has 2 to 40 lowercase letters, digits or dashes. It cannot change later.</p>}
          </form>
          <Problem message={createError} />
        </section>
        <section className="flex flex-col gap-3">
          <h2 className="type-section-title">Archived projects</h2>
          <Problem message={error} />
          {projects && projects.length === 0 && <EmptyState className="text-left">No archived projects.</EmptyState>}
          {/* Plain rows with a hairline between them, no box around each. */}
          <ul className="divide-y divide-border border-y border-border">
            {projects?.map((project) => <li key={project.id}>
              <a href={`#/projects/${encodeURIComponent(project.id)}`} className="flex min-h-11 items-center gap-3 px-3 py-2 hover:bg-accent/60">
                <span className="min-w-0 flex-1 truncate font-medium">{project.name}</span>
                <Badge tone={project.role === "owner" ? "info" : "outline"}>{project.role}</Badge>
                <span className="w-24 text-right text-xs text-muted-foreground">{relTime(Date.parse(project.updatedAt))}</span>
              </a>
            </li>)}
          </ul>
        </section>
      </PageColumn>
    </div>
  );
}

export function ProjectPage({ api, route, id, tab = DEFAULT_PROJECT_TAB, item = null, personId, threads, focusComposerRequest = null, onComposerFocusHandled, onNewWorkItem, onFocusedWorkItemChange, onChatViewChange, onArchiveChat }: {
  api: OrchestraApi;
  /** The route of the page: Threads keeps the thread of its second pane in it. */
  route: Route;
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
  onChatViewChange: (chat: RegistryCurrentChat | null, handle: ChatViewHandle | null) => void;
  /** Archive a thread of the pane with Undo, staying on the list. */
  onArchiveChat: (chat: RegistryChat) => void;
}) {
  const project = useQuery(projectQuery(api, id));
  const threadPane = useThreadPane(route);
  const preferences = usePreferences(api, id).preferences;
  const density = preferences.density;
  const back = <a href="#/projects" aria-label="Back to projects" className="flex size-10 items-center justify-center rounded-md hover:bg-accent"><ArrowLeft className="size-5" /></a>;

  const p = project.data;
  if (project.error && !p) {
    return (
      <div className="flex flex-col gap-3">
        <PageHeader width="list" title="Project" back={back} />
        <PageColumn width="list"><Problem message={describe(project.error)} /></PageColumn>
      </div>
    );
  }
  if (!p) return <DelayedPending label="Loading…" className="m-4" />;
  const activeTab = PROJECT_TABS.find((candidate) => candidate.id === tab) ?? PROJECT_TABS[0]!;
  const content = {
    overview: <Suspense fallback={<QuietProjectSkeleton kind="overview" />}><ProjectOverview api={api} project={p} /></Suspense>,
    threads: <LeadProjectPage api={api} project={p} focusComposerRequest={focusComposerRequest} onComposerFocusHandled={onComposerFocusHandled}
      threadList={threads && <ProjectThreadList projectId={p.id} context={threads} density={density} pane={threadPane.control} />} />,
    work: <Suspense fallback={<QuietProjectSkeleton kind="work" />}><WorkBoard key={personId} api={api} project={p} personId={personId} flyoutItemId={item}
      onNewWorkItem={onNewWorkItem && ((status) => onNewWorkItem(p.id, status))} onFocusedWorkItemChange={onFocusedWorkItemChange} /></Suspense>,
    settings: <Suspense fallback={<DelayedPending label="Loading settings…" />}><ProjectSettings api={api} project={p} /></Suspense>,
  };

  // The width of the tab's content, and the one width of the header and the tabs on every tab of the project
  // (docs/architecture.md, "Layout"): switching tabs never moves the title or the tab row.
  const tabs = projectTabsFor(p);
  const work = workLayout(trackingModeOf(p), preferences);
  const width = projectTabWidth(activeTab.id, work);
  const chrome = projectChromeWidth(tabs.map((candidate) => candidate.id), work);

  return (
    <div className={activeTab.id === "threads" ? "flex h-full min-h-0 flex-col" : "flex flex-col"}>
      <ProjectChrome api={api} project={p} tab={activeTab.id} width={chrome} back={back}
        onAskLead={p.state === "active" && allows(p.role, "write") ? () => go({ page: "new-thread", projectId: id }) : undefined}
        onNewWorkItem={p.state === "active" && allows(p.role, "write") && onNewWorkItem ? () => onNewWorkItem(id, null) : undefined} />
      {activeTab.id === "threads"
        ? <>{activeTab.render({ api, project: p, content })}
          <ThreadPane api={api} personId={personId} state={threadPane} onChatViewChange={onChatViewChange} onArchiveChat={onArchiveChat} /></>
        : <PageColumn width={width} className="pt-6">{activeTab.render({ api, project: p, content })}</PageColumn>}
    </div>
  );
}

