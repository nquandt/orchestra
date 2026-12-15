import { useCallback, useEffect, useMemo, useState, type FormEvent, type ReactNode } from "react";
import { type Me, type Project } from "@orchestra/orchestra-contract";
import type { SandApi, SessionFilter } from "@orchestra/client-core/api.ts";
import type { Backend, SessionSummary } from "@orchestra/client-core/types.ts";
import { SandUiProvider, type SandLinkProps, type SandRoute, type SandUi } from "@orchestra/ui-session/context.tsx";
import { AppFrame, useAppWide, type AppFrameNavigationItem } from "@orchestra/ui-session/components/app-frame.tsx";
import { AppMenu } from "@orchestra/ui-session/components/app-menu.tsx";
import { LoadingState } from "@orchestra/ui-session/components/app-state.tsx";
import { SignInFailed } from "@orchestra/ui-session/components/signin-failed.tsx";
import { Button } from "@orchestra/ui-session/components/ui/button.tsx";
import { Input, Label } from "@orchestra/ui-session/components/ui/input.tsx";
import { describe, loadAuth, OrchestraApi, type Auth } from "./api.ts";
import { HomePage, ItemPage, ProjectPage, ProjectsPage, SettingsPage, useLoad } from "./pages.tsx";
import { ProjectSessionPage } from "./sessions.tsx";
import { LeadNewChatPage, LeadThreadPage } from "./lead.tsx";
import { OrchestraSessionList } from "./session-list.tsx";
import { tagProjectSession } from "./session-groups.ts";
import { go, useRoute, type Route } from "./route.ts";
import { orchestraNavigationItems, sidebarFor } from "./navigation.ts";
import { OrchestraMark } from "@orchestra/ui-session/components/brand.tsx";

export function Mark({ className = "size-6" }: { className?: string }) {
  return <OrchestraMark className={className} />;
}

type State =
  | { kind: "loading" }
  | { kind: "failed"; message: string }
  | { kind: "signed-out"; auth: Auth }
  | { kind: "ready"; auth: Auth; api: OrchestraApi; me: Me };

export function App() {
  const [state, setState] = useState<State>({ kind: "loading" });

  const enter = useCallback(async (auth: Auth) => {
    if (!auth.signedIn) return setState({ kind: "signed-out", auth });
    const api = new OrchestraApi(auth, () => setState({ kind: "signed-out", auth }));
    try {
      setState({ kind: "ready", auth, api, me: await api.me() });
    } catch (error) {
      if (!auth.signedIn) return setState({ kind: "signed-out", auth });
      setState({ kind: "failed", message: describe(error) });
    }
  }, []);

  useEffect(() => {
    loadAuth().then(enter, (error) => setState({ kind: "failed", message: describe(error) }));
  }, [enter]);

  if (state.kind === "loading") return <Center><LoadingState label="Loading…" /></Center>;
  if (state.kind === "failed") return <SignInFailed title="Orchestra cannot start" retryLabel="Try again" message={state.message} onRetry={() => location.reload()} />;
  if (state.kind === "signed-out") return <SignIn auth={state.auth} onSignedIn={() => enter(state.auth)} />;
  return (
    <Shell api={state.api} me={state.me} onSignOut={() => { state.auth.signOut(); setState({ kind: "signed-out", auth: state.auth }); }} />
  );
}

function Pages({ api, route, me, onSignOut, projects, projectsError, wide, onNewChat, focusComposerRequest, onComposerFocusHandled }: {
  api: OrchestraApi;
  route: Route;
  me: Me;
  onSignOut: () => void;
  projects: Project[] | null;
  projectsError: string | null;
  wide: boolean;
  onNewChat: (projectId?: string) => void;
  focusComposerRequest: number | null;
  onComposerFocusHandled: (request: number) => void;
}) {
  if (route.page === "settings") return <SettingsPage api={api} me={me} onSignOut={onSignOut} />;
  if (route.page === "new-chat") return <LeadNewChatPage key={route.projectId ?? "new-chat"} api={api} projects={projects} projectsError={projectsError} personId={me.id}
    preferredProjectId={route.projectId} focusComposerRequest={focusComposerRequest} onComposerFocusHandled={onComposerFocusHandled} />;
  if (route.page === "home") return wide
    ? <div className="scrollbar-thin h-full min-h-0 overflow-y-auto overscroll-contain"><HomePage api={api} projects={projects} projectsError={projectsError} personId={me.id} /></div>
    : <OrchestraSessionList api={api} projects={projects} wide={false} mobileBrand={<Mark className="size-7" />} onNewChat={onNewChat} />;
  if (route.page === "lead-thread") return <LeadThreadPage key={`${route.projectId}:${route.threadId}`} api={api} projectId={route.projectId} threadId={route.threadId} />;
  if (route.page === "item") return <ItemPage key={`${route.projectId}:${route.itemId}`} api={api} projectId={route.projectId} itemId={route.itemId} />;
  if (route.page === "session") return <ProjectSessionPage key={`${route.projectId}:${route.sessionId}`} api={api} projectId={route.projectId} sessionId={route.sessionId} />;
  if (route.page === "project") return <ProjectPage key={route.id} api={api} id={route.id} tab={route.tab}
    focusComposerRequest={route.tab === "chats" ? focusComposerRequest : null} onComposerFocusHandled={onComposerFocusHandled} />;
  return <ProjectsPage api={api} />;
}

function Center({ children }: { children: ReactNode }) {
  return <main className="mx-auto flex min-h-full max-w-sm flex-col justify-center gap-3 px-4 py-10">{children}</main>;
}

function SignIn({ auth, onSignedIn }: { auth: Auth; onSignedIn: () => void }) {
  const [user, setUser] = useState("");
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!user.trim()) return;
    await auth.start(user);
    onSignedIn();
  };
  return (
    <Center>
      <div className="flex items-center gap-2">
        <Mark />
        <h1 className="text-lg font-semibold">Orchestra</h1>
      </div>
      {auth.mode === "entra" ? (
        <>
          <p className="text-muted-foreground">Sign in with your Microsoft account.</p>
          <Button variant="default" size="lg" onClick={() => void auth.start()}>Sign in</Button>
        </>
      ) : (
        <form onSubmit={submit} className="flex flex-col gap-2">
          <p className="rounded-md bg-warn-bg px-3 py-2 text-xs text-warn">
            Dev sign-in: for a local test only. Any user id signs in, with no password.
          </p>
          <Label htmlFor="dev-user">User id</Label>
          <Input id="dev-user" autoFocus value={user} onChange={(e) => setUser(e.target.value)} placeholder="alice" />
          <Button type="submit" variant="default" disabled={!user.trim()}>Sign in</Button>
        </form>
      )}
    </Center>
  );
}


function Shell({ api, me, onSignOut }: { api: OrchestraApi; me: Me; onSignOut: () => void }) {
  const route = useRoute();
  const [composerFocus, setComposerFocus] = useState<{ projectId: string; request: number } | null>(null);
  const openNewChat = useCallback((projectId?: string) => {
    setComposerFocus((current) => ({ projectId: projectId ?? "", request: (current?.request ?? 0) + 1 }));
    go({ page: "new-chat", ...(projectId ? { projectId } : {}) });
  }, []);
  const onComposerFocusHandled = useCallback((request: number) => {
    setComposerFocus((current) => current?.request === request ? null : current);
  }, []);
  const wide = useAppWide();
  const loadProjects = useCallback(() => api.projects("active"), [api]);
  const { value: projects, error: projectsError, reload: reloadProjects } = useLoad(loadProjects);
  useEffect(() => {
    window.addEventListener("focus", reloadProjects);
    return () => window.removeEventListener("focus", reloadProjects);
  }, [reloadProjects]);
  const sessionUi = useMemo(() => makeOrchestraSessionUi(api), [api]);
  const navigationItems: AppFrameNavigationItem[] = orchestraNavigationItems(route).map(({ label, active, href, icon: Icon }) => ({
    label,
    active,
    content: <a href={href} title={label} aria-label={label} className="flex size-full items-center justify-center rounded-md hover:bg-accent hover:text-foreground"><Icon /></a>,
  }));
  const activeLeadProjectId = route.page === "lead-thread" ? route.projectId : undefined;
  const activeLeadThreadId = route.page === "lead-thread" ? route.threadId : undefined;
  const focusComposerRequest = route.page === "new-chat"
    ? composerFocus?.request ?? null
    : route.page === "project" && route.tab === "chats" && composerFocus?.projectId === route.id
      ? composerFocus.request
      : null;
  const sidebar = wide && sidebarFor(route) === "chats"
    ? <OrchestraSessionList api={api} projects={projects} wide activeLeadProjectId={activeLeadProjectId} activeLeadThreadId={activeLeadThreadId} onNewChat={openNewChat} />
    : null;
  const immersive = route.page === "home" || route.page === "new-chat" || route.page === "session" || route.page === "settings" || route.page === "lead-thread" || (route.page === "project" && route.tab === "chats");

  return (
    <SandUiProvider value={sessionUi}>
      <AppFrame
        appName="Orchestra"
        logo={<a href="#/" aria-label="Orchestra" className="flex items-center justify-center"><Mark className="size-7" /></a>}
        navigationItems={navigationItems}
        accountMenu={<AppMenu appName="Orchestra" version={__APP_VERSION__} baseUrl={import.meta.env.BASE_URL} onSettings={() => go({ page: "settings" })} onSignOut={onSignOut} accountName={me.login} />}
        sidebar={sidebar}
        sidebarClassName="w-[380px] xl:w-[420px]"
        contentClassName={immersive ? "h-full min-h-0 overflow-hidden" : "min-h-0 overflow-hidden"}
        baseUrl={import.meta.env.BASE_URL}
      >
        {route.page === "project"
          ? <div className={`h-full min-h-0 min-w-0 px-4 pt-6 pb-6 ${route.tab === "chats" ? "overflow-hidden" : "overflow-y-auto overscroll-contain"}`}>
              <Pages api={api} route={route} me={me} onSignOut={onSignOut} projects={projects} projectsError={projectsError} wide={wide}
                onNewChat={openNewChat} focusComposerRequest={focusComposerRequest} onComposerFocusHandled={onComposerFocusHandled} />
            </div>
          : route.page === "settings"
            ? <div className="h-full min-w-0 overflow-hidden px-4 pt-6 pb-6">
                <div className="h-full w-full max-w-xl">
                  <Pages api={api} route={route} me={me} onSignOut={onSignOut} projects={projects} projectsError={projectsError} wide={wide}
                    onNewChat={openNewChat} focusComposerRequest={focusComposerRequest} onComposerFocusHandled={onComposerFocusHandled} />
                </div>
              </div>
            : immersive
              ? <Pages api={api} route={route} me={me} onSignOut={onSignOut} projects={projects} projectsError={projectsError} wide={wide}
                  onNewChat={openNewChat} focusComposerRequest={focusComposerRequest} onComposerFocusHandled={onComposerFocusHandled} />
              : <div className="h-full min-w-0 overflow-y-auto overscroll-contain px-4 pt-6 pb-6">
                  <div className="w-full max-w-3xl">
                    <Pages api={api} route={route} me={me} onSignOut={onSignOut} projects={projects} projectsError={projectsError} wide={wide}
                      onNewChat={openNewChat} focusComposerRequest={focusComposerRequest} onComposerFocusHandled={onComposerFocusHandled} />
                  </div>
                </div>}
      </AppFrame>
    </SandUiProvider>
  );
}

function makeOrchestraSessionUi(api: OrchestraApi): SandUi {
  const projectBySession = new Map<string, string>();
  const listSessions = async (filter: SessionFilter = {}): Promise<SessionSummary[]> => {
    const projects = await api.projects("active");
    const batches = await Promise.all(projects.map(async (project) => ({
      project,
      sessions: await api.projectSessions(project.id),
    })));
    const sessions = batches.flatMap(({ project, sessions }) => sessions.map((session) => {
      projectBySession.set(session.id, project.id);
      return tagProjectSession(session, project.id, project.name);
    }));
    return sessions.filter((session) => (!filter.backend || session.backend.id === filter.backend) && (!filter.project || session.project.id === filter.project))
      .sort((a, b) => b.updatedAt - a.updatedAt);
  };
  const sandApi = {
    listSessions,
    subscribeList: (onChange: () => void) => {
      const unsubscribe = api.subscribeSandSessions(onChange);
      const refresh = () => onChange();
      window.addEventListener("focus", refresh);
      document.addEventListener("visibilitychange", refresh);
      return () => {
        unsubscribe();
        window.removeEventListener("focus", refresh);
        document.removeEventListener("visibilitychange", refresh);
      };
    },
    searchTranscripts: (query: string) => api.searchSandTranscripts(query),
    listBackends: async () => [] as Backend[],
    listProjects: async () => (await api.projects("active")).map(({ id, name }) => ({ id, name, kind: "shared" as const })),
  } as unknown as SandApi;
  const href = (route: SandRoute): string => {
    if (route.to === "settings") return "#/settings";
    if (route.to === "new") return "#/";
    if (route.to === "session") {
      const projectId = route.projectId ?? projectBySession.get(route.id);
      return projectId ? `#/projects/${encodeURIComponent(projectId)}/sessions/${encodeURIComponent(route.id)}` : "#/";
    }
    if (route.to === "sandboxTerminal") return "#/";
    return "#/";
  };
  const Link = ({ route, className, title, children }: SandLinkProps) => <a href={href(route)} className={className} title={title}>{children}</a>;
  const navigate = (route: SandRoute) => {
    if (route.to === "new") {
      location.hash = "#/";
      return;
    }
    location.hash = href(route);
  };
  return { api: sandApi, Link, navigate };
}
