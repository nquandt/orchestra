import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { ArrowLeft, CircleStop } from "lucide-react";
import type { Project } from "@orchestra/orchestra-contract";
import type { SessionWorkLink } from "@orchestra/orchestra-contract";
import type { SessionSnapshot } from "@orchestra/client-core/types.ts";
import { EmptyState, ErrorState, LoadingState } from "@orchestra/ui-session/components/app-state.tsx";
import { Button } from "@orchestra/ui-session/components/ui/button.tsx";
import { StatusBadge } from "@orchestra/ui-session/components/status.tsx";
import { SessionConversation, useSessionStore, type SessionChatApi } from "@orchestra/ui-session/components/session-chat.tsx";
import { describe, type OrchestraApi } from "./api.ts";
import { useLoad } from "./pages.tsx";
import { PageHeader } from "@orchestra/ui-session/components/settings-page.tsx";

function SessionPageHeader({ title, sub, actions }: { title: ReactNode; sub?: ReactNode; actions?: ReactNode }) {
  return <PageHeader title={title} sub={sub} actions={actions} back={<a href="#/" aria-label="Back to chats" className="flex size-10 items-center justify-center rounded-md hover:bg-accent"><ArrowLeft className="size-5" /></a>} />;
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
