import { Suspense, useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import { useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { Menu as MenuIcon } from "lucide-react";
import { allows, type LeadThread, type Me, type Project, type WorkItem } from "@orchestra/orchestra-contract";
import type { SandApi, SessionFilter } from "@orchestra/client-core/api.ts";
import type { Backend, SessionSummary } from "@orchestra/client-core/types.ts";
import { SandUiProvider, type SandLinkProps, type SandRoute, type SandUi } from "@orchestra/ui-session/context.tsx";
import { SignInFailed } from "@orchestra/ui-session/components/signin-failed.tsx";
import { Button } from "@orchestra/ui-session/components/ui/button.tsx";
import { Input, Label } from "@orchestra/ui-session/components/ui/input.tsx";
import { WebUpdateBar } from "@orchestra/ui-session/components/web-update-bar.tsx";
import { cachePerson, describe, loadAuth, OrchestraApi, type Auth } from "./api.ts";
import { InboxPage, ItemPage, MyThreadsPage, ProjectPage, ProjectsPage, SettingsPage, StartPage } from "./pages.tsx";
import { DelayedPending } from "./pending.tsx";
import { clearPersistedCache, startPersistence } from "./query-client.ts";
import { keys } from "./query-keys.ts";
import { catchUpTranscript, meQuery, prefetchBoard, prefetchChat, projectsQuery, sessionsQuery, useArchiveThread, workBoardQuery } from "./queries.ts";
import { ProjectSessionPage } from "./sessions.tsx";
import { LeadThreadPage, type ChatViewHandle } from "./lead.tsx";
import { useOrchestraSidebarData } from "./session-list.tsx";
import { leadThreadDisplayTitle } from "./session-list-model.ts";
import { tagProjectSession } from "./session-groups.ts";
import { go, paneThread, routeHash, threadOpenRoute, useRoute, withPaneThread, type Route } from "./route.ts";
import { sidePanelMode } from "./layout-model.ts";
import { defaultCreateProjectId, defaultGoToProjectId, projectIdForRoute } from "./navigation.ts";
import type { ThreadListContext } from "./thread-list.tsx";
import { lastUsedProjectId, overviewStartProjectId, writableProjects } from "./start-page-model.ts";
import { usePreferences } from "./use-preferences.ts";
import { focusRingsOf } from "./preferences-model.ts";
import { OrchestraMark } from "@orchestra/ui-session/components/brand.tsx";
import { Sidebar, useNeedsYouCount } from "./sidebar.tsx";
import { CommandMenu, ShortcutSheet } from "./command-menu.tsx";
import { advanceShortcut, createShortcutRegistry, shouldHandleShortcutInTarget, type ChatShortcut, type KeyStroke, type RegistryChat, type RegistryContext, type RegistryCurrentChat, type RegistryFocusedChat, type ShortcutEntry, type WorkItemShortcut, type WorkItemView } from "./shortcut-registry.ts";
import type { CurrentWorkItemChange } from "./item-page.tsx";
import { NewWorkItemDialog, newItemProjects } from "./new-work-item.tsx";
import { SidePanelSlot } from "./layout.tsx";
import { trackingModeOf } from "./work-view-model.ts";
import { chatPreviewText, chatRowKey, lastChatMessage, moveListFocus } from "./chat-view-model.ts";
export function Mark({ className = "size-6" }: { className?: string }) {
  return <OrchestraMark className={className} />;
}

const SIDEBAR_COLLAPSE_PREFIX = "orchestra.sidebar.collapsed.";
/** An archive waits this long for Undo before it calls the API (an archive stops the lead and its children). */
const ARCHIVE_UNDO_MS = 8_000;

function readSidebarCollapsed(personId: string): boolean {
  try { return window.localStorage.getItem(`${SIDEBAR_COLLAPSE_PREFIX}${personId}`) === "true"; }
  catch { return false; }
}

type State =
  | { kind: "loading" }
  | { kind: "failed"; message: string }
  | { kind: "signed-out"; auth: Auth }
  | { kind: "ready"; auth: Auth; api: OrchestraApi; me: Me };

export function App() {
  const queryClient = useQueryClient();
  const [state, setState] = useState<State>({ kind: "loading" });

  const enter = useCallback(async (auth: Auth) => {
    if (!auth.signedIn) return setState({ kind: "signed-out", auth });
    const api = new OrchestraApi(auth, () => setState({ kind: "signed-out", auth }));
    // The person's cache comes back from IndexedDB first: with it, the last page shows its data at once.
    const person = await cachePerson(auth);
    if (person) await startPersistence(queryClient, person, __APP_VERSION__);
    const cachedMe = queryClient.getQueryData<Me>(keys.me());
    if (cachedMe) {
      setState({ kind: "ready", auth, api, me: cachedMe });
      void queryClient.fetchQuery({ ...meQuery(api), staleTime: 0 }).then(
        (me) => setState((current) => current.kind === "ready" && current.me.id !== me.id ? { ...current, me } : current),
        () => { if (!auth.signedIn) setState({ kind: "signed-out", auth }); },
      );
      return;
    }
    try {
      setState({ kind: "ready", auth, api, me: await queryClient.fetchQuery(meQuery(api)) });
    } catch (error) {
      if (!auth.signedIn) return setState({ kind: "signed-out", auth });
      setState({ kind: "failed", message: describe(error) });
    }
  }, [queryClient]);

  useEffect(() => {
    loadAuth().then(enter, (error) => setState({ kind: "failed", message: describe(error) }));
  }, [enter]);

  if (state.kind === "loading") return <Center><DelayedPending label="Loading…" /></Center>;
  if (state.kind === "failed") return <SignInFailed title="Orchestra cannot start" retryLabel="Try again" message={state.message} onRetry={() => location.reload()} />;
  if (state.kind === "signed-out") return <SignIn auth={state.auth} onSignedIn={() => enter(state.auth)} />;
  return (
    <Shell api={state.api} me={state.me} onSignOut={() => {
      // No data of the person stays in memory or in IndexedDB.
      void clearPersistedCache(queryClient);
      state.auth.signOut();
      setState({ kind: "signed-out", auth: state.auth });
    }} />
  );
}

function Pages(props: PagesProps) {
  // A lazy page (settings, a work item) shows nothing for 300 ms while its code loads, then a loading line.
  return <Suspense fallback={<DelayedPending label="Loading…" className="m-4" />}><PageSwitch {...props} /></Suspense>;
}

interface PagesProps {
  api: OrchestraApi;
  route: Route;
  me: Me;
  onSignOut: () => void;
  projects: Project[] | null;
  projectsError: string | null;
  /** The thread rows of My threads and of a project's Threads page. */
  threads: ThreadListContext;
  focusComposerRequest: number | null;
  onComposerFocusHandled: (request: number) => void;
  focusNewProjectRequest: number | null;
  onNewProjectFocusHandled: (request: number) => void;
  onNewWorkItem: (projectId: string, status: "proposed" | "ready" | null) => void;
  onFocusedWorkItemChange: CurrentWorkItemChange;
  onChatViewChange: (chat: RegistryCurrentChat | null, handle: ChatViewHandle | null) => void;
  onArchiveChat: (chat: RegistryChat) => void;
  /** Archive with Undo and stay on the page (a thread in the second pane). */
  onArchivePaneChat: (chat: RegistryChat) => void;
}

/** A page with its own width and padding, in a scroll box. */
function Scroll({ children }: { children: ReactNode }) {
  return <div className="scrollbar-thin gutter-stable h-full min-h-0 overflow-y-auto overscroll-contain">{children}</div>;
}

function PageSwitch({ api, route, me, onSignOut, projects, projectsError, threads, focusComposerRequest, onComposerFocusHandled, focusNewProjectRequest, onNewProjectFocusHandled, onNewWorkItem, onFocusedWorkItemChange, onChatViewChange, onArchiveChat, onArchivePaneChat }: PagesProps) {
  if (route.page === "settings") return <SettingsPage api={api} me={me} onSignOut={onSignOut} />;
  // `#/` (and the app start): the start page, or the Overview of the last used project (My preferences, Start page).
  if (route.page === "home") return <HomePage api={api} me={me} projects={projects} threads={threads}>
    <Scroll><StartPage api={api} projects={projects} projectsError={projectsError} personId={me.id}
      threads={threads} focusComposerRequest={focusComposerRequest} onComposerFocusHandled={onComposerFocusHandled} /></Scroll>
  </HomePage>;
  // The start page is also New thread: `#/new-thread/{project}` preselects the project.
  if (route.page === "new-thread") {
    const routeProjectId = route.projectId;
    return <Scroll><StartPage key={routeProjectId ?? ""} api={api} projects={projects} projectsError={projectsError} personId={me.id}
      routeProjectId={routeProjectId} threads={threads} focusComposerRequest={focusComposerRequest} onComposerFocusHandled={onComposerFocusHandled} /></Scroll>;
  }
  // A tool page: its panes scroll on their own, the box around them never does.
  if (route.page === "inbox") return <div className="h-full min-h-0 overflow-hidden"><InboxPage api={api} projects={projects} projectsError={projectsError} personId={me.id} /></div>;
  if (route.page === "threads") return <Scroll><MyThreadsPage api={api} route={route} personId={me.id} threads={threads} projectsError={projectsError}
    onChatViewChange={onChatViewChange} onArchiveChat={onArchivePaneChat} /></Scroll>;
  if (route.page === "thread") return <LeadThreadPage key={`${route.projectId}:${route.threadId}`} api={api} projectId={route.projectId} threadId={route.threadId}
    onChatViewChange={onChatViewChange} onArchiveChat={onArchiveChat} />;
  if (route.page === "item") return <ItemPage key={`${route.projectId}:${route.itemId}`} api={api} projectId={route.projectId} itemId={route.itemId} onCurrentWorkItemChange={onFocusedWorkItemChange} onNewWorkItem={onNewWorkItem} />;
  if (route.page === "session") return <ProjectSessionPage key={`${route.projectId}:${route.sessionId}`} api={api} projectId={route.projectId} sessionId={route.sessionId} />;
  if (route.page === "project") return <ProjectPage key={route.id} api={api} route={route} id={route.id} tab={route.tab} item={route.item ?? null} personId={me.id} threads={threads}
    focusComposerRequest={route.tab === "threads" ? focusComposerRequest : null} onComposerFocusHandled={onComposerFocusHandled}
    onNewWorkItem={onNewWorkItem} onFocusedWorkItemChange={onFocusedWorkItemChange} onChatViewChange={onChatViewChange} onArchiveChat={onArchivePaneChat} />;
  return <ProjectsPage api={api} focusNewProjectRequest={focusNewProjectRequest} onNewProjectFocusHandled={onNewProjectFocusHandled} />;
}

/**
 * `#/`: with the start page Overview, the Overview of the project the person used last (the address changes, with no
 * new history entry); else the start page. It waits for the preferences and the thread lists (from the cache at once).
 */
function HomePage({ api, me, projects, threads, children }: { api: OrchestraApi; me: Me; projects: Project[] | null; threads: ThreadListContext; children: ReactNode }) {
  const preferences = usePreferences(api);
  const overview = preferences.preferences.startPage === "overview";
  const waiting = preferences.loading || (overview && (projects === null || (!threads.data.loaded && !threads.data.loadError)));
  const projectId = overview && !waiting ? overviewStartProjectId(projects ?? [], lastUsedProjectId(threads.data.orderedThreads, me.id)) : undefined;
  useEffect(() => {
    if (projectId) location.replace(routeHash({ page: "project", id: projectId, tab: "overview" }));
  }, [projectId]);
  if (waiting || projectId) return <DelayedPending label="Loading…" className="m-4" />;
  return <>{children}</>;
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
  const currentProjectId = projectIdForRoute(route);
  const [composerFocus, setComposerFocus] = useState<{ projectId: string; request: number } | null>(null);
  // The New work item dialog (C, Ctrl+K, a column's +): its project and the status to start with.
  const [newItem, setNewItem] = useState<{ projectId: string; status: "proposed" | "ready" | null } | null>(null);
  const newItemOpen = useRef(false);
  newItemOpen.current = newItem !== null;
  const [newProjectFocusRequest, setNewProjectFocusRequest] = useState(0);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(() => readSidebarCollapsed(me.id));
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [sidePanelSlot, setSidePanelSlot] = useState<HTMLDivElement | null>(null);
  const [commandMenuOpen, setCommandMenuOpen] = useState(false);
  const [shortcutSheetOpen, setShortcutSheetOpen] = useState(false);
  const [desktop, setDesktop] = useState(() => window.matchMedia("(min-width: 768px)").matches);
  const firstProjectRef = useRef<HTMLAnchorElement>(null);
  const drawerCloseButtonRef = useRef<HTMLButtonElement>(null);
  const pendingChord = useRef<KeyStroke | null>(null);
  const chordTimer = useRef<number | null>(null);
  const registryRef = useRef<ShortcutEntry[]>([]);
  const [focusedWorkItem, setFocusedWorkItem] = useState<WorkItem | null>(null);
  const [focusedWorkItemInfo, setFocusedWorkItemInfo] = useState<{ view: WorkItemView; canStartThread: boolean } | null>(null);
  const workItemShortcutRef = useRef<(action: WorkItemShortcut) => void>(() => {});
  const [focusedChat, setFocusedChat] = useState<RegistryFocusedChat | null>(null);
  const [chatListFocused, setChatListFocused] = useState(false);
  const [currentChat, setCurrentChat] = useState<RegistryCurrentChat | null>(null);
  const chatViewRef = useRef<ChatViewHandle | null>(null);
  const [chatPreview, setChatPreview] = useState<{ key: string; text: string } | null>(null);
  const chatPreviewRef = useRef<{ key: string; text: string } | null>(null);
  chatPreviewRef.current = chatPreview;
  const previewRequest = useRef(0);
  const [pendingArchives, setPendingArchives] = useState<(RegistryChat & { committing?: boolean })[]>([]);
  const [archiveError, setArchiveError] = useState<string | null>(null);
  const archiveTimers = useRef(new Map<string, number>());

  // New thread opens the start page; on a project page with that project selected (`#/new-thread/{project}`).
  const openNewThread = useCallback((projectId?: string) => {
    setComposerFocus((current) => ({ projectId: projectId ?? "", request: (current?.request ?? 0) + 1 }));
    // Not `#/`: with the start page Overview, `#/` opens the Overview.
    go(projectId ? { page: "new-thread", projectId } : { page: "new-thread" });
  }, []);
  const onComposerFocusHandled = useCallback((request: number) => {
    setComposerFocus((current) => current?.request === request ? null : current);
  }, []);
  const openNewWorkItem = useCallback((projectId: string, status: "proposed" | "ready" | null = null) => {
    setCommandMenuOpen(false);
    setNewItem({ projectId, status });
  }, []);
  const onNewProjectFocusHandled = useCallback((request: number) => {
    setNewProjectFocusRequest((current) => current === request ? 0 : current);
  }, []);
  const onFocusedWorkItemChange = useCallback<CurrentWorkItemChange>((item, run, info) => {
    setFocusedWorkItem(item);
    // Keep the same object when nothing changed: a new one would render the page again, and the page reports again.
    const next = item ? info ?? { view: "card" as const, canStartThread: false } : null;
    setFocusedWorkItemInfo((current) => current && next && current.view === next.view && current.canStartThread === next.canStartThread ? current : next);
    workItemShortcutRef.current = run ?? (() => {});
  }, []);

  useEffect(() => {
    const query = window.matchMedia("(min-width: 768px)");
    const update = () => setDesktop(query.matches);
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);
  useEffect(() => setSidebarCollapsed(readSidebarCollapsed(me.id)), [me.id]);
  useEffect(() => {
    if (!drawerOpen || desktop) return;
    const frame = window.requestAnimationFrame(() => drawerCloseButtonRef.current?.focus());
    return () => window.cancelAnimationFrame(frame);
  }, [drawerOpen, desktop]);

  const queryClient = useQueryClient();
  // One cache for the sidebar and the pages: a page that was open shows at once, and reads again in the background.
  const projectsResult = useQuery(projectsQuery(api, "active"));
  const projects = projectsResult.data ?? null;
  const projectsError = projectsResult.error && !projectsResult.data ? describe(projectsResult.error) : null;
  const sidebarData = useOrchestraSidebarData(api, projects, me.id);
  const archiveThread = useArchiveThread(api);
  const prefetchChatRow = useCallback((thread: LeadThread) => prefetchChat(queryClient, api, thread, me.id), [queryClient, api, me.id]);
  const prefetchProject = useCallback((projectId: string) => prefetchBoard(queryClient, api, projectId), [queryClient, api]);
  const hiddenChatKeys = useMemo(() => new Set(pendingArchives.map(chatRowKey)), [pendingArchives]);
  useEffect(() => () => {
    for (const timer of archiveTimers.current.values()) window.clearTimeout(timer);
    archiveTimers.current.clear();
  }, []);
  const archiveChat = useCallback((chat: RegistryChat) => {
    const key = chatRowKey(chat);
    if (archiveTimers.current.has(key)) return;
    const timer = window.setTimeout(() => {
      archiveTimers.current.delete(key);
      // Undo has passed: the row stays hidden while the archive call runs.
      setPendingArchives((current) => current.map((candidate) => chatRowKey(candidate) === key ? { ...candidate, committing: true } : candidate));
      // The mutation takes the chat out of the cached list at once and puts it back if the server refuses.
      void archiveThread.mutateAsync({ id: chat.id, projectId: chat.projectId }).then(() => setArchiveError(null), (failure) => {
        setArchiveError(`The thread “${chat.title}” was not archived: ${describe(failure)}`);
      }).finally(() => {
        setPendingArchives((current) => current.filter((candidate) => chatRowKey(candidate) !== key));
      });
    }, ARCHIVE_UNDO_MS);
    archiveTimers.current.set(key, timer);
    setPendingArchives((current) => [...current.filter((candidate) => chatRowKey(candidate) !== key), chat]);
    setChatPreview((current) => current?.key === key ? null : current);
  }, [archiveThread]);
  const undoArchive = useCallback((chat: RegistryChat) => {
    const key = chatRowKey(chat);
    const timer = archiveTimers.current.get(key);
    if (timer !== undefined) window.clearTimeout(timer);
    archiveTimers.current.delete(key);
    setPendingArchives((current) => current.filter((candidate) => chatRowKey(candidate) !== key));
  }, []);
  const archiveFromView = useCallback((chat: RegistryChat) => {
    archiveChat(chat);
    go({ page: "threads" });
  }, [archiveChat]);
  const onChatRowFocus = useCallback((thread: LeadThread, title: string) => {
    setFocusedChat({ id: thread.id, projectId: thread.projectId, title, canArchive: thread.ownerUserId === me.id && thread.state !== "archived" });
    setChatListFocused(true);
  }, [me.id]);
  const onChatRowBlur = useCallback((_thread: LeadThread, next: EventTarget | null) => {
    setChatListFocused(false);
    const element = next as { closest?: (selector: string) => Element | null } | null;
    // Another row sets its own focus; the command menu keeps the focused chat so its actions stay listed.
    if (element?.closest?.("[data-chat-row]") || element?.closest?.('[role="dialog"]')) return;
    setFocusedChat(null);
  }, []);
  const onChatViewChange = useCallback((chat: RegistryCurrentChat | null, handle: ChatViewHandle | null) => {
    setCurrentChat(chat);
    chatViewRef.current = handle;
  }, []);
  const toggleChatPreview = useCallback((chat: RegistryChat) => {
    const key = chatRowKey(chat);
    const request = previewRequest.current + 1;
    previewRequest.current = request;
    if (chatPreviewRef.current?.key === key) {
      setChatPreview(null);
      return;
    }
    setChatPreview({ key, text: "Loading the last message…" });
    // The transcript cache of the chat (the chat page reads it too): only the items after its cursor load.
    void catchUpTranscript(queryClient, api, chat.id).then(
      (transcript) => { if (previewRequest.current === request) setChatPreview({ key, text: chatPreviewText(lastChatMessage(transcript.items)) }); },
      (failure) => { if (previewRequest.current === request) setChatPreview({ key, text: `The last message did not load: ${describe(failure)}` }); },
    );
  }, [api, queryClient]);
  const chatRows = useCallback((): HTMLElement[] => {
    const active = document.activeElement;
    const list = active instanceof Element ? active.closest("[data-chat-list]") : null;
    return list ? [...list.querySelectorAll<HTMLElement>("[data-chat-row]")] : [];
  }, []);
  const focusChatRow = useCallback((direction: 1 | -1) => {
    const rows = chatRows();
    const keys = rows.map((row) => row.dataset.chatRow ?? "");
    const active = document.activeElement instanceof HTMLElement ? document.activeElement.dataset.chatRow ?? null : null;
    const next = moveListFocus(keys, active, direction);
    // The row's focus prefetches its chat (OrchestraLeadThreadEntry), so Enter opens it at once.
    if (next !== null) rows[keys.indexOf(next)]?.focus();
  }, [chatRows]);
  const runChatShortcut = useCallback((action: ChatShortcut, chat: RegistryChat) => {
    if (action === "focus-next") focusChatRow(1);
    else if (action === "focus-previous") focusChatRow(-1);
    else if (action === "open") go(threadOpenRoute(route, { projectId: chat.projectId, threadId: chat.id }, sidePanelMode(window.innerWidth) === "pane"));
    else if (action === "preview") toggleChatPreview(chat);
    else if (action === "archive") {
      const key = chatRowKey(chat);
      const rows = chatRows();
      const keys = rows.map((row) => row.dataset.chatRow ?? "");
      if (keys.includes(key)) {
        // Keep the keyboard in the list: the focus moves to the next row before this one hides.
        const rest = keys.filter((candidate) => candidate !== key);
        const next = rest[Math.min(keys.indexOf(key), rest.length - 1)];
        if (next) rows[keys.indexOf(next)]?.focus();
      }
      const viewing = route.page === "thread" && route.projectId === chat.projectId && route.threadId === chat.id;
      const inPane = paneThread(route);
      if (viewing) archiveFromView(chat);
      else archiveChat(chat);
      if (inPane?.projectId === chat.projectId && inPane.threadId === chat.id) go(withPaneThread(route, null));
    } else chatViewRef.current?.run(action);
  }, [archiveChat, archiveFromView, chatRows, focusChatRow, route, toggleChatPreview]);
  const needsYouCount = useNeedsYouCount(api, me.id);
  // The work items of the command menu: the board cache of the current project.
  const commandWorkItems = useQuery({ ...workBoardQuery(api, currentProjectId ?? ""), enabled: Boolean(currentProjectId) }).data ?? [];

  const toggleSidebar = useCallback(() => {
    if (!desktop) {
      setDrawerOpen((open) => !open);
      return;
    }
    setSidebarCollapsed((current) => {
      const next = !current;
      try { window.localStorage.setItem(`${SIDEBAR_COLLAPSE_PREFIX}${me.id}`, String(next)); } catch { /* Storage can be disabled. */ }
      return next;
    });
  }, [desktop, me.id]);
  const openShortcuts = useCallback(() => {
    setCommandMenuOpen(false);
    setShortcutSheetOpen(true);
    setDrawerOpen(false);
  }, []);
  const openCommandMenu = useCallback(() => {
    setShortcutSheetOpen(false);
    setCommandMenuOpen((open) => !open);
    setDrawerOpen(false);
  }, []);
  const closeOverlays = useCallback(() => {
    if (newItem) {
      setNewItem(null);
      return;
    }
    if (commandMenuOpen || shortcutSheetOpen || drawerOpen) {
      setCommandMenuOpen(false);
      setShortcutSheetOpen(false);
      setDrawerOpen(false);
      return;
    }
    if (route.page === "item") {
      go({ page: "project", id: route.projectId, tab: "work" });
      return;
    }
    if (route.page === "thread") {
      chatViewRef.current?.escape();
      return;
    }
    // A thread in the second pane: Esc closes its child peek, else the pane.
    if (paneThread(route)) {
      if (!chatViewRef.current?.closePeek()) go(withPaneThread(route, null));
      return;
    }
    workItemShortcutRef.current("close-peek");
  }, [newItem, commandMenuOpen, shortcutSheetOpen, drawerOpen, route]);
  const openProjectListing = useCallback(() => go({ page: "projects" }), []);
  const createProject = useCallback(() => {
    setNewProjectFocusRequest((request) => request + 1);
    go({ page: "projects" });
  }, []);
  const focusFirstProject = useCallback(() => {
    if (desktop) {
      firstProjectRef.current?.focus();
      return;
    }
    setDrawerOpen(true);
    window.requestAnimationFrame(() => firstProjectRef.current?.focus());
  }, [desktop]);
  // The project of New thread: the current page's project when the person may write to it, else none (the start page).
  const newThreadProjectId = currentProjectId && writableProjects(projects ?? []).some((project) => project.id === currentProjectId) ? currentProjectId : undefined;
  const actions = useMemo(() => ({
    openCommandMenu,
    openShortcutSheet: openShortcuts,
    closeOverlays,
    // Not the default create project: off a project page the start page picks the last used project.
    newThread: () => openNewThread(newThreadProjectId),
    newWorkItem: openNewWorkItem,
    createProject,
    openProjectsListing: openProjectListing,
    openInbox: () => go({ page: "inbox" }),
    openMyThreads: () => go({ page: "threads" }),
    openWork: (projectId: string) => go({ page: "project", id: projectId, tab: "work" }),
    focusFirstProject,
    openSettings: () => go({ page: "settings" }),
    toggleSidebar,
    openProject: (projectId: string) => go({ page: "project", id: projectId }),
    openThread: (projectId: string, threadId: string) => go({ page: "thread", projectId, threadId }),
    openProjectSettings: (projectId: string) => go({ page: "project", id: projectId, tab: "settings" }),
    openWorkItem: (projectId: string, itemId: string) => go({ page: "item", projectId, itemId }),
    workItemShortcut: (action: WorkItemShortcut) => workItemShortcutRef.current(action),
    chatShortcut: runChatShortcut,
  }), [openCommandMenu, openShortcuts, closeOverlays, openNewThread, newThreadProjectId, openNewWorkItem, createProject, openProjectListing, focusFirstProject, toggleSidebar, runChatShortcut]);
  const currentProject = currentProjectId ? projects?.find((project) => project.id === currentProjectId) : undefined;
  // Create, from any page: the current page's project, else a default. Go to Work: the current project, else a default.
  const createProjectId = defaultCreateProjectId(projects ?? [], currentProjectId);
  const workProjectId = defaultGoToProjectId(projects ?? [], currentProjectId);
  const registry = useMemo(() => createShortcutRegistry({
    projects: projects ?? [],
    threads: sidebarData.orderedThreads.filter((thread) => !hiddenChatKeys.has(chatRowKey(thread))).map((thread) => ({
      id: thread.id,
      projectId: thread.projectId,
      title: leadThreadDisplayTitle(thread.title, sidebarData.titleSummaries.get(thread.id) ?? null),
    })),
    workItems: commandWorkItems.map((item) => ({ id: item.id, projectId: item.projectId, title: item.title })),
    currentProjectId,
    createProjectId,
    workProjectId,
    focusedWorkItem: focusedWorkItem && focusedWorkItem.projectId === currentProjectId ? {
      id: focusedWorkItem.id,
      projectId: focusedWorkItem.projectId,
      title: focusedWorkItem.title,
      state: focusedWorkItem.state,
      hasPullRequest: Boolean(focusedWorkItem.submission?.pullRequests.length),
      trackingMode: currentProject ? trackingModeOf(currentProject) : undefined,
      canStartThread: focusedWorkItemInfo?.canStartThread ?? false,
    } : undefined,
    workItemView: focusedWorkItemInfo?.view ?? "card",
    canWriteFocusedWorkItem: Boolean(currentProject && allows(currentProject.role, "write")),
    dispatchEnabled: api.dispatchEnabled,
    focusedChat: focusedChat && !hiddenChatKeys.has(chatRowKey(focusedChat)) ? focusedChat : undefined,
    chatListFocused,
    currentChat: currentChat ?? undefined,
    actions,
  }), [projects, sidebarData.orderedThreads, sidebarData.titleSummaries, hiddenChatKeys, commandWorkItems, currentProjectId, createProjectId, workProjectId, currentProject, focusedWorkItem, focusedWorkItemInfo, api.dispatchEnabled, focusedChat, chatListFocused, currentChat, actions]);
  registryRef.current = registry;
  const context: RegistryContext = currentProjectId ? "project" : "global";

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      // The New work item dialog keeps its keys; Esc closes it.
      if (newItemOpen.current && event.key !== "Escape") return;
      if (!shouldHandleShortcutInTarget(event, event.target)) return;
      const step = advanceShortcut(registryRef.current, event, context, pendingChord.current);
      if (chordTimer.current !== null) window.clearTimeout(chordTimer.current);
      pendingChord.current = step.kind === "pending" ? step.first : null;
      if (step.kind === "pending") {
        event.preventDefault();
        chordTimer.current = window.setTimeout(() => { pendingChord.current = null; chordTimer.current = null; }, 1_000);
      } else if (step.kind === "matched") {
        event.preventDefault();
        step.entry.run();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      if (chordTimer.current !== null) window.clearTimeout(chordTimer.current);
    };
  }, [context]);

  const sessionUi = useMemo(() => makeOrchestraSessionUi(api, queryClient), [api, queryClient]);
  const focusComposerRequest = route.page === "new-thread" || route.page === "home"
    ? composerFocus?.request ?? null
    : route.page === "project" && route.tab === "threads" && composerFocus?.projectId === route.id ? composerFocus.request : null;
  const projectNames = useMemo(() => new Map((projects ?? []).map((project) => [project.id, project.kind === "workspace" ? "Workspace" : project.name] as const)), [projects]);
  // The row density of the thread lists: the person's default (a project's Threads page uses the project's value).
  const personalPreferences = usePreferences(api);
  const density = personalPreferences.preferences.density;
  // Focus rings: the person's default (not a project value) on the document root; tokens.css reads the attribute.
  const focusRings = focusRingsOf(personalPreferences.document);
  useEffect(() => {
    document.documentElement.dataset.focusRings = focusRings;
  }, [focusRings]);
  const threads = useMemo<ThreadListContext>(() => ({
    data: sidebarData, projectNames, hiddenKeys: hiddenChatKeys, preview: chatPreview,
    onRowFocus: onChatRowFocus, onRowBlur: onChatRowBlur, onPrefetch: prefetchChatRow, density,
  }), [sidebarData, projectNames, hiddenChatKeys, chatPreview, onChatRowFocus, onChatRowBlur, prefetchChatRow, density]);
  const focusProjectRequest = route.page === "projects" && newProjectFocusRequest > 0 ? newProjectFocusRequest : null;
  const pageProps = {
    api, route, me, onSignOut, projects, projectsError, threads,
    focusComposerRequest, onComposerFocusHandled, focusNewProjectRequest: focusProjectRequest,
    onNewProjectFocusHandled, onNewWorkItem: openNewWorkItem, onFocusedWorkItemChange,
    onChatViewChange, onArchiveChat: archiveFromView, onArchivePaneChat: archiveChat,
  };
  const immersive = route.page === "home" || route.page === "inbox" || route.page === "threads" || route.page === "new-thread" || route.page === "session" || route.page === "settings" || route.page === "thread" || (route.page === "project" && route.tab === "threads");
  const closeMobile = useCallback(() => setDrawerOpen(false), []);
  const canCreateThread = (projects ?? []).some((project) => project.state === "active" && allows(project.role, "write"));
  const sidebarProps = {
    me, route, projects, runningSessionCounts: sidebarData.runningSessionCounts, needsYouCount, currentProjectId, firstProjectRef,
    closeButtonRef: drawerCloseButtonRef, onToggleCollapsed: toggleSidebar, onNewThread: () => openNewThread(newThreadProjectId), onNewProject: createProject, canCreateThread,
    onOpenSettings: () => go({ page: "settings" }), onOpenShortcuts: openShortcuts, onOpenCommandMenu: openCommandMenu, onSignOut, onCloseMobile: closeMobile, onPrefetchProject: prefetchProject,
  };
  const sidebar = <Sidebar {...sidebarProps} collapsed={sidebarCollapsed} />;

  return (
    <SandUiProvider value={sessionUi}>
      <div className="flex h-dvh flex-col px-safe pt-safe pb-safe">
        <WebUpdateBar appName="Orchestra" baseUrl={import.meta.env.BASE_URL} />
        <div className="flex min-h-0 flex-1">
          <aside className={`hidden shrink-0 border-r border-border md:flex ${sidebarCollapsed ? "w-16" : "w-60"}`}>{sidebar}</aside>
          {drawerOpen && <div className="fixed inset-0 z-[60] md:hidden">
            <button type="button" aria-label="Dismiss sidebar" onClick={closeMobile} className="absolute inset-0 size-full bg-black/40" />
            <aside className="absolute inset-y-0 left-0 w-[min(20rem,85vw)] border-r border-border bg-background pt-safe pb-safe shadow-xl">
              <Sidebar {...sidebarProps} collapsed={false} />
            </aside>
          </div>}
          <div className="flex min-h-0 min-w-0 flex-1 flex-col">
            <header className="flex h-12 shrink-0 items-center gap-2 border-b border-border px-3 md:hidden">
              <button type="button" aria-label="Open sidebar" onClick={() => setDrawerOpen(true)} className="rounded-md p-2 hover:bg-accent"><MenuIcon className="size-5" /></button>
              <a href="#/" aria-label="Orchestra start page" className="flex min-w-0 items-center gap-2 rounded-md"><Mark className="size-6" /><span className="text-sm font-semibold">Orchestra</span></a>
              <button type="button" onClick={openCommandMenu} aria-label="Open command menu" className="ml-auto rounded-md border border-border px-2 py-1 text-xs text-muted-foreground">⌘/Ctrl+K</button>
            </header>
            {/* The main area is a row: the page, then the side panel slot (the work item flyout). relative: below
                the panel breakpoint the panel covers the right side of the page. The page boxes have no top padding,
                so a sticky page header sits at the very top. Each page centres its own column (layout.tsx). */}
            <main className="relative flex min-h-0 min-w-0 flex-1 overflow-hidden">
              <SidePanelSlot.Provider value={sidePanelSlot}>
                {route.page === "project"
                  ? <div className={`gutter-stable h-full min-h-0 min-w-0 flex-1 ${route.tab === "threads" ? "overflow-hidden" : "overflow-x-hidden overflow-y-auto overscroll-contain pb-12"}`}><Pages {...pageProps} /></div>
                  : immersive ? <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col"><Pages {...pageProps} /></div>
                    : <div className="gutter-stable h-full min-w-0 flex-1 overflow-y-auto overscroll-contain pb-12"><Pages {...pageProps} /></div>}
              </SidePanelSlot.Provider>
              <div ref={setSidePanelSlot} className="contents" />
            </main>
          </div>
        </div>
        {(pendingArchives.some((chat) => !chat.committing) || archiveError) && <div className="pointer-events-none fixed inset-x-0 bottom-4 z-[65] flex flex-col items-center gap-2 px-3">
          {pendingArchives.filter((chat) => !chat.committing).map((chat) => <div key={chatRowKey(chat)} role="status" className="pointer-events-auto flex max-w-md items-center gap-3 rounded-lg border border-border bg-card px-3 py-2 text-sm shadow-lg">
            <span className="min-w-0 flex-1 truncate">Archived “{chat.title}”</span>
            <Button size="sm" variant="outline" onClick={() => undoArchive(chat)}>Undo</Button>
          </div>)}
          {archiveError && <div role="alert" className="pointer-events-auto flex max-w-md items-center gap-3 rounded-lg border border-danger/40 bg-card px-3 py-2 text-sm text-danger shadow-lg">
            <span className="min-w-0 flex-1">{archiveError}</span>
            <Button size="sm" variant="ghost" onClick={() => setArchiveError(null)}>Dismiss</Button>
          </div>}
        </div>}
        {newItem && <NewWorkItemDialog key={`${newItem.projectId}:${newItem.status ?? ""}`} api={api} projects={newItemProjects(projects ?? [])}
          projectId={newItem.projectId} status={newItem.status} onClose={() => setNewItem(null)} />}
        <CommandMenu open={commandMenuOpen} entries={registry} context={context} projectName={currentProject?.name ?? null} onClose={() => setCommandMenuOpen(false)} />
        <ShortcutSheet open={shortcutSheetOpen} entries={registry} context={context} onClose={() => setShortcutSheetOpen(false)} />
      </div>
    </SandUiProvider>
  );
}

function makeOrchestraSessionUi(api: OrchestraApi, queryClient: QueryClient): SandUi {
  const projectBySession = new Map<string, string>();
  // The session lists of the cache (the sidebar reads them): a fresh list is not read again.
  const listSessions = async (filter: SessionFilter = {}): Promise<SessionSummary[]> => {
    const projects = await queryClient.fetchQuery(projectsQuery(api, "active"));
    const batches = await Promise.all(projects.map(async (project) => ({
      project,
      sessions: await queryClient.fetchQuery(sessionsQuery(api, project.id)),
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
    listProjects: async () => (await queryClient.fetchQuery(projectsQuery(api, "active"))).map(({ id, name }) => ({ id, name, kind: "shared" as const })),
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
