import { useCallback, useEffect, useMemo, useState, type FormEvent, type ReactNode } from "react";
import { ArrowLeft, ArrowUp, CircleStop } from "lucide-react";
import { allows, type Project } from "@orchestra/orchestra-contract";
import type { SessionWorkLink } from "@orchestra/orchestra-contract";
import type { SessionSnapshot } from "@orchestra/client-core/types.ts";
import type { ApprovalMode } from "@orchestra/client-core/types.ts";
import { EmptyState, ErrorState, LoadingState } from "@orchestra/ui-session/components/app-state.tsx";
import { Button } from "@orchestra/ui-session/components/ui/button.tsx";
import { ModelSelect } from "@orchestra/ui-session/components/model-select.tsx";
import { Select } from "@orchestra/ui-session/components/ui/input.tsx";
import { ApprovalModeSelect } from "@orchestra/ui-session/components/approval-mode-select.tsx";
import { StatusBadge } from "@orchestra/ui-session/components/status.tsx";
import { SessionConversation, useSessionStore, type SessionChatApi } from "@orchestra/ui-session/components/session-chat.tsx";
import { describe, type OrchestraApi } from "./api.ts";
import { useLoad } from "./pages.tsx";
import { go } from "./route.ts";
import { PageHeader } from "@orchestra/ui-session/components/settings-page.tsx";

export function SessionProjectChooser({ projects, error }: { projects: Project[] | null; error: string | null }) {
  const writable = useMemo(() => projects?.filter((project) => project.state === "active" && allows(project.role, "write")) ?? [], [projects]);
  useEffect(() => {
    if (writable.length === 1) go({ page: "session-new", projectId: writable[0]!.id });
  }, [writable]);
  return (
    <div className="flex h-full min-h-0 flex-col">
      <SessionPageHeader title="New session" sub="Choose a project" />
      <div className="scrollbar-thin min-h-0 flex-1 overflow-y-auto overscroll-contain mx-auto w-full max-w-3xl space-y-3 p-4">
        {error && <ErrorState>{error}</ErrorState>}
        {!projects && !error && <LoadingState label="Loading projects…" />}
        {projects && writable.length === 0 && <EmptyState className="text-left">Only project owners and members may create sessions. Create or join a writable project first.</EmptyState>}
        <ul className="divide-y rounded-md border">
          {writable.length > 1 && writable.map((project) => (
            <li key={project.id}><a href={`#/projects/${encodeURIComponent(project.id)}/sessions/new`} className="flex min-h-11 items-center gap-3 px-3 py-2.5 hover:bg-accent">
              <span className="min-w-0 flex-1 truncate font-medium">{project.name}</span>
              <span className="text-xs text-muted-foreground">{project.role}</span>
            </a></li>
          ))}
        </ul>
      </div>
    </div>
  );
}
function SessionPageHeader({ title, sub, actions }: { title: ReactNode; sub?: ReactNode; actions?: ReactNode }) {
  return <PageHeader title={title} sub={sub} actions={actions} back={<a href="#/" aria-label="Back to sessions" className="flex size-10 items-center justify-center rounded-md hover:bg-accent"><ArrowLeft className="size-5" /></a>} />;
}


export function ProjectSessionNewPage({ api, projectId }: { api: OrchestraApi; projectId: string }) {
  const loadProject = useCallback(() => api.project(projectId), [api, projectId]);
  const { value: project, error: projectError } = useLoad(loadProject);
  const writable = project !== null && allows(project.role, "write") && project.state === "active";
  const loadRepos = useCallback(() => api.repositories(projectId), [api, projectId]);
  const { value: repositories, error: repoError } = useLoad(loadRepos, writable);
  const loadWorkItems = useCallback(() => api.workItems(projectId, "ready"), [api, projectId]);
  const { value: readyWorkItems, error: workItemsError } = useLoad(loadWorkItems, writable);
  const [sandReady, setSandReady] = useState<boolean | null>(null);
  const [sandError, setSandError] = useState<string | null>(null);
  useEffect(() => {
    if (!writable) return;
    let live = true;
    void api.sandAvailable().then((ready) => { if (live) setSandReady(ready); }, (failure) => {
      if (live) { setSandError(describe(failure)); setSandReady(false); }
    });
    return () => { live = false; };
  }, [api, writable]);
  const loadModels = useCallback(() => api.sandModels("omp"), [api]);
  const { value: modelList, error: modelError } = useLoad(loadModels, sandReady === true);
  const loadBackend = useCallback(() => api.sandBackend(), [api]);
  const { value: backend, error: backendError } = useLoad(loadBackend, sandReady === true);
  const [prompt, setPrompt] = useState("");
  const [pickedModel, setPickedModel] = useState<string>();
  const [approvalMode, setApprovalMode] = useState<ApprovalMode>("auto");
  const [selectedWorkItemId, setSelectedWorkItemId] = useState("");
  const [clientItemId] = useState(() => crypto.randomUUID());
  const sandboxName = `orchestra-${clientItemId.slice(0, 8)}`;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const storedModel = (() => { try { return localStorage.getItem("orchestra.model.omp"); } catch { return null; } })();
  const modelWanted = pickedModel ?? storedModel;
  const selectedModel = modelWanted && modelList?.models.some((model) => model.id === modelWanted) ? modelWanted : modelList?.default ?? undefined;
  const noModel = modelList !== null && modelList !== undefined && modelList.models.length === 0;

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy || !prompt.trim() || !backend || !repositories || !readyWorkItems || !project || !selectedModel) return;
    setBusy(true);
    setError(null);
    try {
      const id = await api.createProjectSession(projectId, backend, prompt.trim(), selectedModel, repositories, approvalMode, selectedWorkItemId || undefined, clientItemId, sandboxName);
      go({ page: "session", projectId, sessionId: id });
    } catch (failure) {
      setError(describe(failure));
    } finally {
      setBusy(false);
    }
  };

  if (projectError) return <div className="flex h-full min-h-0 flex-col"><SessionPageHeader title="New session" sub="Project unavailable" /><ErrorState className="m-4">{projectError}</ErrorState></div>;
  if (!project) return <div className="flex h-full min-h-0 flex-col"><SessionPageHeader title="New session" /><LoadingState label="Loading project…" className="m-4" /></div>;
  if (!writable) return <div className="flex h-full min-h-0 flex-col"><SessionPageHeader title="New session" sub={project.name} /><EmptyState className="m-4 text-left">Only project owners and members may create sessions in this project.</EmptyState></div>;
  if (sandReady === null) return <div className="flex h-full min-h-0 flex-col"><SessionPageHeader title="New session" sub={`${project.name} · Your inference`} /><LoadingState label="Checking Sand sign-in…" className="m-4" /></div>;
  if (!sandReady) return (
    <div className="flex h-full min-h-0 flex-col">
      <SessionPageHeader title="New session" sub={`${project.name} · Your inference`} />
      <div className="m-4 flex flex-col gap-2">
        <p className="text-sm text-muted-foreground">Sign in to Sand with your own account to create a project session using your model login.</p>
        {sandError && <ErrorState>{sandError}</ErrorState>}
        <Button className="min-h-10 w-fit" onClick={() => void api.connectSand().catch((failure) => setSandError(describe(failure)))}>Sign in to Sand</Button>
      </div>
    </div>
  );

  return (
    <div className="flex h-full min-h-0 flex-col">
      <SessionPageHeader title="New session" sub={`${project.name} · Your inference`} />
      <div className="scrollbar-thin flex min-h-0 flex-1 items-center justify-center overflow-y-auto px-3 py-6 sm:px-4">
        <div className="w-full max-w-[720px]">
          <h1 className="mb-4 text-center text-xl font-semibold tracking-tight">What must the agent do?</h1>
          <form onSubmit={submit} className="rounded-xl border border-input bg-card shadow-sm focus-within:border-ring">
            <textarea value={prompt} rows={3} onChange={(event) => setPrompt(event.target.value)} aria-label="Prompt"
              placeholder="Describe the task. Enter sends it, Shift+Enter makes a new line."
              onKeyDown={(event) => { if (event.key === "Enter" && !event.shiftKey && !("ontouchstart" in window)) { event.preventDefault(); void submit(event); } }}
              className="block max-h-[280px] min-h-24 w-full resize-y bg-transparent px-3 pt-3 pb-1 text-[15px] leading-6 placeholder:text-muted-foreground focus:outline-none" />
            <label className="flex min-h-10 items-center gap-2 px-2 text-xs text-muted-foreground">Work item
              <Select aria-label="Work item" value={selectedWorkItemId} onChange={(event) => setSelectedWorkItemId(event.target.value)} className="min-h-10 max-w-[20rem] rounded-md bg-transparent px-1 text-xs text-foreground">
                <option value="">Create from this prompt</option>
                {readyWorkItems?.map((item) => <option key={item.id} value={item.id}>{item.title}</option>)}
              </Select>
            </label>
            <div className="flex flex-wrap items-center gap-2 px-2 pb-2">
              <label className="flex min-h-10 items-center gap-2 rounded-md px-2 text-xs text-muted-foreground">Model
                <ModelSelect label="Model" value={selectedModel} models={modelList?.models ?? []} disabled={noModel || !modelList}
                  onChange={(model) => { setPickedModel(model); try { localStorage.setItem("orchestra.model.omp", model); } catch { /* local preference is optional */ } }}
                  className="min-h-10 max-w-[15rem] rounded-md bg-transparent px-1 text-xs text-foreground" />
              </label>
              <label className="flex min-h-10 items-center gap-2 rounded-md px-2 text-xs text-muted-foreground">Approval mode
                <ApprovalModeSelect value={approvalMode} onChange={setApprovalMode} className="min-h-10 max-w-[6rem] rounded-md bg-transparent px-1 text-xs text-foreground" />
              </label>
              <Button type="submit" variant="default" className="ml-auto min-h-10 min-w-10" disabled={busy || !prompt.trim() || !backend || !repositories || !readyWorkItems || !selectedModel} aria-label="Start session" title="Start session">
                {busy ? "Starting…" : <><ArrowUp />Start</>}
              </Button>
            </div>
          </form>
          <p className="mt-2 px-1 text-xs text-muted-foreground">This session uses your Sand model login and is visible only to you. {repositories?.length === 0 ? "No project repositories are bound, so the sandbox starts in an empty folder. Install tools in the sandbox." : "Project repositories are added in binding order."} A work item is created from this prompt unless you choose a ready item.</p>
          {(repoError || backendError || modelError) && <ErrorState className="mt-2 text-xs">{repoError ?? backendError ?? modelError}</ErrorState>}
          {workItemsError && <ErrorState className="mt-2 text-xs">{workItemsError}</ErrorState>}
          {noModel && <ErrorState className="mt-2 text-xs">No model is available for your Sand account. Sign in to a model provider in Sand, then reload.</ErrorState>}
          {!backend && !backendError && <EmptyState className="mt-2 text-left text-xs">Sand has no backend available for a new session.</EmptyState>}
          {error && <ErrorState className="mt-2 text-xs">{error}</ErrorState>}
        </div>
      </div>
    </div>
  );
}

export function ProjectSessionPage({ api, projectId, sessionId }: { api: OrchestraApi; projectId: string; sessionId: string }) {
  const loadProject = useCallback(() => api.project(projectId), [api, projectId]);
  const { value: project, error: projectError } = useLoad(loadProject);
  const loadLinks = useCallback(() => api.sessionWorkLinks(projectId), [api, projectId]);
  const { value: links, error: linksError } = useLoad(loadLinks, project !== null);
  const [sandReady, setSandReady] = useState<boolean | null>(null);
  const [sandError, setSandError] = useState<string | null>(null);
  useEffect(() => {
    if (!project) return;
    let live = true;
    void api.sandAvailable().then((ready) => { if (live) setSandReady(ready); }, (failure) => {
      if (live) { setSandError(describe(failure)); setSandReady(false); }
    });
    return () => { live = false; };
  }, [api, project]);
  const loadSessions = useCallback(() => api.projectSessions(projectId), [api, projectId]);
  const { value: sessions, error: sessionsError } = useLoad(loadSessions, sandReady === true && project !== null);
  const loadSnapshot = useCallback(() => api.sandSession(sessionId), [api, sessionId]);
  const { value: snapshot, error: snapshotError, reload } = useLoad(loadSnapshot, sandReady === true && sessions?.some((session) => session.id === sessionId) === true);

  if (projectError) return <div className="flex h-full min-h-0 flex-col"><SessionPageHeader title="Project session" sub="Project unavailable" /><ErrorState className="m-4">{projectError}</ErrorState></div>;
  if (!project) return <div className="flex h-full min-h-0 flex-col"><SessionPageHeader title="Project session" /><LoadingState label="Loading project…" className="m-4" /></div>;
  if (sandReady === null) return <div className="flex h-full min-h-0 flex-col"><SessionPageHeader title="Project session" sub={project.name} /><LoadingState label="Checking Sand sign-in…" className="m-4" /></div>;
  if (!sandReady) return (
    <div className="flex h-full min-h-0 flex-col">
      <SessionPageHeader title="Project session" sub={project.name} />
      <div className="m-4 flex flex-col gap-2">
        <p className="text-sm text-muted-foreground">Sign in to Sand with your own account to view this session.</p>
        {sandError && <ErrorState>{sandError}</ErrorState>}
        <Button className="min-h-10 w-fit" onClick={() => void api.connectSand().catch((failure) => setSandError(describe(failure)))}>Sign in to Sand</Button>
      </div>
    </div>
  );
  if (sessionsError) return <div className="flex h-full min-h-0 flex-col"><SessionPageHeader title="Project session" sub={project.name} /><ErrorState className="m-4">{sessionsError}</ErrorState></div>;
  if (!sessions) return <div className="flex h-full min-h-0 flex-col"><SessionPageHeader title="Project session" sub={project.name} /><LoadingState label="Loading your project sessions…" className="m-4" /></div>;
  if (!sessions.some((session) => session.id === sessionId)) return <div className="flex h-full min-h-0 flex-col"><SessionPageHeader title="Project session" sub={project.name} /><EmptyState className="m-4 text-left">This session is not in your sessions for this project.</EmptyState></div>;
  if (snapshotError) return <div className="flex h-full min-h-0 flex-col"><SessionPageHeader title="Project session" sub={project.name} /><div className="m-4 flex flex-col gap-2"><ErrorState>{snapshotError}</ErrorState><Button variant="outline" className="min-h-10 w-fit" onClick={reload}>Reload session</Button></div></div>;
  if (snapshot === null) return <div className="flex h-full min-h-0 flex-col"><SessionPageHeader title="Project session" sub={project.name} /><LoadingState label="Loading session…" className="m-4" /></div>;
  if (!snapshot) return <div className="flex h-full min-h-0 flex-col"><SessionPageHeader title="Project session" sub={project.name} /><EmptyState className="m-4 text-left">Sand did not return this session.</EmptyState></div>;
  if (!links && !linksError) return <div className="flex h-full min-h-0 flex-col"><SessionPageHeader title="Project session" sub={project.name} /><LoadingState label="Loading work link…" className="m-4" /></div>;
  return <ProjectSessionChat api={api} project={project} snapshot={snapshot} workLink={links?.find((link) => link.sessionId === sessionId)} workLinkError={linksError} onResync={reload} />;
}

function ProjectSessionChat({ api, project, snapshot, workLink, workLinkError, onResync }: { api: OrchestraApi; project: Project; snapshot: SessionSnapshot; workLink?: SessionWorkLink; workLinkError: string | null; onResync: () => void }) {
  const chatApi = useMemo<SessionChatApi>(() => ({
    subscribe: (id, after, onEvent) => api.subscribeSand(id, after, onEvent),
    markRead: (id) => api.sandMarkRead(id),
    sendPrompt: (id, text, intent) => api.sandSendPrompt(id, text, intent),
    cancelPrompt: (id, promptId) => api.sandCancelPrompt(id, promptId),
    configure: (id, settings) => api.sandConfigure(id, settings),
    setApprovalMode: (id, approvalMode) => api.sandSetApprovalMode(id, approvalMode),
    retryPrompt: (id, promptId, model) => api.sandRetryPrompt(id, promptId, model),
    answerRequest: (id, requestId, decision) => api.sandAnswerRequest(id, requestId, decision),
  }), [api]);
  const store = useSessionStore(snapshot, chatApi, onResync);
  const loadModels = useCallback(() => api.sandModels(store.session.harness), [api, store.session.harness]);
  const { value: modelList, error: modelError } = useLoad(loadModels);
  const session = store.session;
  const running = session.status === "running" || session.status === "starting";

  return (
    <div className="flex h-full min-h-0 flex-col">
      <SessionPageHeader title={session.title || "Project session"} sub={<>{project.name} · {session.harnessLabel} · Your session{workLink && <> · <a className="underline" href={`#/projects/${encodeURIComponent(project.id)}/work/${encodeURIComponent(workLink.itemId)}`}>Work: {workLink.workItemTitle} ({workLink.workItemState.replace("_", " ")})</a></>}</>}
        actions={<><StatusBadge status={session.status} attention={session.attention} />{running && <Button variant="outline" className="min-h-10" onClick={() => void api.sandInterrupt(session.id)} aria-label="Interrupt"><CircleStop /><span className="hidden sm:inline">Interrupt</span></Button>}</>} />
      {modelError && <ErrorState className="px-3 py-1 text-xs">{modelError}</ErrorState>}
      {workLinkError && <ErrorState className="px-3 py-1 text-xs">Work item link unavailable: {workLinkError}</ErrorState>}
      <SessionConversation store={store} api={chatApi} models={modelList?.models ?? []} />
    </div>
  );
}
