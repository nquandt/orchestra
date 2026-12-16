import { useMemo, useState, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, CircleStop } from "lucide-react";
import type { Project } from "@orchestra/orchestra-contract";
import type { SessionWorkLink } from "@orchestra/orchestra-contract";
import type { SessionSnapshot } from "@orchestra/client-core/types.ts";
import { EmptyState, ErrorState } from "@orchestra/ui-session/components/app-state.tsx";
import { Button } from "@orchestra/ui-session/components/ui/button.tsx";
import { StatusBadge } from "@orchestra/ui-session/components/status.tsx";
import { SessionConversation, useSessionStore, type SessionChatApi } from "@orchestra/ui-session/components/session-chat.tsx";
import { describe, type OrchestraApi } from "./api.ts";
import { DelayedPending, loaded } from "./pending.tsx";
import { liveChatApi, modelsQuery, projectQuery, sandStatusQuery, sessionLinksQuery, sessionsQuery, useLiveSnapshot } from "./queries.ts";
import { PageHeader } from "@orchestra/ui-session/components/settings-page.tsx";

function SessionPageHeader({ title, sub, actions }: { title: ReactNode; sub?: ReactNode; actions?: ReactNode }) {
  return <PageHeader title={title} sub={sub} actions={actions} back={<a href="#/threads" aria-label="Back to my threads" className="flex size-10 items-center justify-center rounded-md hover:bg-accent"><ArrowLeft className="size-5" /></a>} />;
}



export function ProjectSessionPage({ api, projectId, sessionId }: { api: OrchestraApi; projectId: string; sessionId: string }) {
  const projectResult = loaded(useQuery(projectQuery(api, projectId)));
  const project = projectResult.value;
  const projectError = projectResult.error;
  const linksResult = loaded(useQuery({ ...sessionLinksQuery(api, projectId), enabled: project !== null }));
  const links = linksResult.value;
  const linksError = linksResult.error;
  const sandStatus = useQuery({ ...sandStatusQuery(api), enabled: project !== null });
  const sandReady = sandStatus.data ?? (sandStatus.isError ? false : null);
  const [signInError, setSandError] = useState<string | null>(null);
  const sandError = signInError ?? (sandStatus.error ? describe(sandStatus.error) : null);
  const sessionsResult = loaded(useQuery({ ...sessionsQuery(api, projectId), enabled: sandReady === true && project !== null }));
  const sessions = sessionsResult.value;
  const sessionsError = sessionsResult.error;
  const member = sessions?.some((session) => session.id === sessionId) === true;
  const live = useLiveSnapshot(api, sessionId, sandReady === true && member);
  const snapshot = live.snapshot === undefined ? null : live.snapshot ?? undefined;
  const snapshotError = live.error;
  const reload = live.resync;

  if (projectError) return <div className="flex h-full min-h-0 flex-col"><SessionPageHeader title="Project session" sub="Project unavailable" /><ErrorState className="m-4">{projectError}</ErrorState></div>;
  if (!project) return <div className="flex h-full min-h-0 flex-col"><SessionPageHeader title="Project session" /><DelayedPending label="Loading project…" className="m-4" /></div>;
  if (sandReady === null) return <div className="flex h-full min-h-0 flex-col"><SessionPageHeader title="Project session" sub={project.name} /><DelayedPending label="Checking Sand sign-in…" className="m-4" /></div>;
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
  if (!sessions) return <div className="flex h-full min-h-0 flex-col"><SessionPageHeader title="Project session" sub={project.name} /><DelayedPending label="Loading your project sessions…" className="m-4" /></div>;
  if (!sessions.some((session) => session.id === sessionId)) return <div className="flex h-full min-h-0 flex-col"><SessionPageHeader title="Project session" sub={project.name} /><EmptyState className="m-4 text-left">This session is not in your sessions for this project.</EmptyState></div>;
  if (snapshotError) return <div className="flex h-full min-h-0 flex-col"><SessionPageHeader title="Project session" sub={project.name} /><div className="m-4 flex flex-col gap-2"><ErrorState>{snapshotError}</ErrorState><Button variant="outline" className="min-h-10 w-fit" onClick={reload}>Reload session</Button></div></div>;
  if (snapshot === null) return <div className="flex h-full min-h-0 flex-col"><SessionPageHeader title="Project session" sub={project.name} /><DelayedPending label="Loading session…" className="m-4" /></div>;
  if (!snapshot) return <div className="flex h-full min-h-0 flex-col"><SessionPageHeader title="Project session" sub={project.name} /><EmptyState className="m-4 text-left">Sand did not return this session.</EmptyState></div>;
  if (!links && !linksError) return <div className="flex h-full min-h-0 flex-col"><SessionPageHeader title="Project session" sub={project.name} /><DelayedPending label="Loading work link…" className="m-4" /></div>;
  return <ProjectSessionChat key={live.generation} api={api} project={project} snapshot={snapshot} workLink={links?.find((link) => link.sessionId === sessionId)} workLinkError={linksError} onResync={reload} />;
}

function ProjectSessionChat({ api, project, snapshot, workLink, workLinkError, onResync }: { api: OrchestraApi; project: Project; snapshot: SessionSnapshot; workLink?: SessionWorkLink; workLinkError: string | null; onResync: () => void }) {
  const queryClient = useQueryClient();
  // The stream's events go into the session store and into the cache (the sidebar and a later visit read them).
  const chatApi = useMemo<SessionChatApi>(() => liveChatApi(api, queryClient), [api, queryClient]);
  // The snapshot of this generation: the store is made once (a resync remounts this component with a new key).
  const [initial] = useState(snapshot);
  const store = useSessionStore(initial, chatApi, onResync);
  const models = useQuery(modelsQuery(api, store.session.harness));
  const modelList = models.data;
  const modelError = models.error && !models.data ? describe(models.error) : null;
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
