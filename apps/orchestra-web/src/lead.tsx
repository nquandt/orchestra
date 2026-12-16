import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { allows, type Project } from "@orchestra/orchestra-contract";
import { ArrowLeft, MoreHorizontal, X } from "lucide-react";
import type { SessionSnapshot } from "@orchestra/client-core/types.ts";
import { EmptyState, ErrorState } from "@orchestra/ui-session/components/app-state.tsx";
import { Button } from "@orchestra/ui-session/components/ui/button.tsx";
import { ModelSelect } from "@orchestra/ui-session/components/model-select.tsx";
import { PageHeader } from "@orchestra/ui-session/components/settings-page.tsx";
import { SessionConversation, useSessionStore, type SessionChatApi } from "@orchestra/ui-session/components/session-chat.tsx";
import { describe, type OrchestraApi } from "./api.ts";
import { DelayedPending } from "./pending.tsx";
import { keys } from "./query-keys.ts";
import { delegationTranscriptQuery, leadSettingsQuery, liveChatApi, meQuery, modelsQuery, projectQuery, sandStatusQuery, sessionsQuery, threadQuery, threadTranscriptQuery, useCreateThread, useDelegationAction, useLiveSnapshot, useRenameThread, useSaveLeadSettings, useThreadVisibility } from "./queries.ts";
import type { Lead, LeadDelegation, LeadSettingsBody, LeadThread, LeadTranscriptItem } from "@orchestra/orchestra-contract";
import { leadThreadTitleFromGoal } from "./session-list-model.ts";
import type { RegistryChat, RegistryCurrentChat } from "./shortcut-registry.ts";
import { chatHeaderState, delegationStepState, ESCAPE_STOP_WINDOW_MS, leadCanStop, pressEscape, renamedTitle, STATE_DOT, type LeadSessionState, type StateLabel } from "./chat-view-model.ts";
import { requestKindText } from "./requests.tsx";
import { PullRequestList } from "./submission.tsx";

/** The lead or one of its running children waits for an answer in Sand (Sand 0.33.0 or later). */
function waitingForAnswer(thread: LeadThread): boolean {
  return thread.openRequests.length > 0 || thread.children.some((child) => child.openRequests.length > 0);
}

export function LeadListLayout({ children, composer }: { children: ReactNode; composer: ReactNode }) {
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-x-hidden">
      <div className="scrollbar-thin min-h-0 min-w-0 flex-1 overflow-y-auto overscroll-contain">{children}</div>
      <div className="shrink-0 bg-background pt-3 pb-safe">{composer}</div>
    </div>
  );
}

export function defaultNewChatProjectId(projects: readonly Project[], preferredProjectId?: string): string {
  const writable = projects.filter((project) => project.state === "active" && allows(project.role, "write"));
  if (preferredProjectId && writable.some((project) => project.id === preferredProjectId)) return preferredProjectId;
  return writable.find((project) => project.kind === "workspace")?.id ?? (writable.length === 1 ? writable[0]!.id : "");
}

function LeadComposer({ api, project, currentUserId, focusComposerRequest, onComposerFocusHandled }: {
  api: OrchestraApi;
  project: Project;
  currentUserId: string | null;
  focusComposerRequest?: number | null;
  onComposerFocusHandled?: (request: number) => void;
}) {
  const createLeadThread = useCreateThread(api);
  const [title, setTitle] = useState("");
  const [prompt, setPrompt] = useState("");
  const creating = createLeadThread.isPending;
  const [createError, setCreateError] = useState<string | null>(null);
  const promptRef = useRef<HTMLTextAreaElement>(null);
  const writable = project.state === "active" && allows(project.role, "write") && currentUserId !== null;

  useEffect(() => {
    if (focusComposerRequest == null || !promptRef.current) return;
    promptRef.current.focus();
    onComposerFocusHandled?.(focusComposerRequest);
  }, [focusComposerRequest, onComposerFocusHandled]);

  const createThread = async (event: FormEvent) => {
    event.preventDefault();
    if (!prompt.trim() || creating || !writable) return;
    setCreateError(null);
    try {
      // The new chat goes into the sidebar list and the chat cache before its page opens.
      const thread = await createLeadThread.mutateAsync({ projectId: project.id, input: {
        clientThreadId: crypto.randomUUID(),
        title: title.trim() || leadThreadTitleFromGoal(prompt),
        prompt: prompt.trim(),
      } });
      location.hash = `#/projects/${encodeURIComponent(project.id)}/threads/${encodeURIComponent(thread.id)}`;
    } catch (failure) {
      setCreateError(describe(failure));
    }
  };

  return (
    // One box: the title, the goal and the send button are fields of one composer, with no box inside it.
    <form onSubmit={createThread} className="mx-auto flex w-full max-w-3xl flex-col gap-2">
      {createError && <ErrorState>{createError}</ErrorState>}
      <div className="flex min-w-0 flex-col rounded-md border border-input bg-background focus-within:ring-2 focus-within:ring-ring">
        <label className="sr-only" htmlFor="lead-title">Thread title (optional)</label>
        <input id="lead-title" value={title} onChange={(event) => setTitle(event.target.value)} maxLength={200} disabled={!writable || creating}
          placeholder="Thread title (optional)" className="min-h-10 border-b border-border bg-transparent px-3 text-sm text-foreground outline-none" />
        <label className="sr-only" htmlFor="lead-prompt">What should the lead work on?</label>
        <textarea ref={promptRef} id="lead-prompt" value={prompt} onChange={(event) => setPrompt(event.target.value)} maxLength={16 * 1024} rows={4}
          disabled={!writable || creating} placeholder="Give the lead a goal…" className="min-h-24 min-w-0 w-full resize-y bg-transparent px-3 py-2 text-sm outline-none" />
        <div className="flex items-center justify-end gap-2 px-2 pb-2">
          <Button type="submit" variant="default" disabled={!writable || creating || !prompt.trim()}>{creating ? "Starting…" : "Start thread"}</Button>
        </div>
      </div>
      {!writable && <p className="text-xs text-muted-foreground">You need write access to an active project to start a thread.</p>}
    </form>
  );
}

export function LeadNewChatPage({ api, projects, projectsError, personId, preferredProjectId, focusComposerRequest = null, onComposerFocusHandled }: {
  api: OrchestraApi;
  projects: Project[] | null;
  projectsError: string | null;
  personId: string;
  preferredProjectId?: string;
  focusComposerRequest?: number | null;
  onComposerFocusHandled?: (request: number) => void;
}) {
  const [selectedProjectId, setSelectedProjectId] = useState("");
  const writableProjects = projects?.filter((project) => project.state === "active" && allows(project.role, "write")) ?? [];
  useEffect(() => {
    if (!projects) return;
    setSelectedProjectId((current) => writableProjects.some((project) => project.id === current)
      ? current
      : defaultNewChatProjectId(projects, preferredProjectId));
  }, [preferredProjectId, projects]);
  const selectedProject = writableProjects.find((project) => project.id === selectedProjectId) ?? null;

  return (
    <div className="flex h-full min-h-0 flex-col gap-4 overflow-y-auto p-4 sm:px-6">
      <PageHeader title="New thread" back={<a href="#/threads" aria-label="Back to my threads" className="flex size-10 items-center justify-center rounded-md hover:bg-accent"><ArrowLeft className="size-5" /></a>} />
      {projectsError && <ErrorState>{projectsError}</ErrorState>}
      <label className="flex max-w-3xl flex-col gap-1 text-sm font-medium" htmlFor="new-thread-project">
        Project
        <select id="new-thread-project" value={selectedProjectId} disabled={!projects || writableProjects.length === 0}
          onChange={(event) => {
            const projectId = event.target.value;
            setSelectedProjectId(projectId);
          }}
          className="min-h-10 rounded-md border border-input bg-background px-3 text-sm font-normal outline-none focus-visible:ring-2 focus-visible:ring-ring">
          <option value="" disabled>{projects ? "Choose a project" : "Loading projects…"}</option>
          {writableProjects.map((project) => <option key={project.id} value={project.id}>{project.kind === "workspace" ? "Workspace" : project.name}</option>)}
        </select>
      </label>
      {!projects && !projectsError && <DelayedPending label="Loading projects…" />}
      {projects && writableProjects.length === 0 && <p className="text-sm text-muted-foreground">You need write access to an active project to start a thread.</p>}
      {projects && writableProjects.length > 1 && !selectedProject && <p className="text-sm text-muted-foreground">Choose a project for this thread.</p>}
      {selectedProject && <LeadComposer key={selectedProject.id} api={api} project={selectedProject} currentUserId={personId}
        focusComposerRequest={focusComposerRequest} onComposerFocusHandled={onComposerFocusHandled} />}
    </div>
  );
}

export function LeadProjectPage({ api, project, threadList = null, focusComposerRequest = null, onComposerFocusHandled }: {
  api: OrchestraApi;
  project: Project;
  /** The thread rows of the project, above the composer. */
  threadList?: ReactNode;
  focusComposerRequest?: number | null;
  onComposerFocusHandled?: (request: number) => void;
}) {
  const meResult = useQuery(meQuery(api));
  const leadResult = useQuery({ ...leadSettingsQuery(api, project.id), enabled: meResult.data !== undefined });
  const modelsResult = useQuery(modelsQuery(api, "omp"));
  const saveLeadSettings = useSaveLeadSettings(api, project.id);
  const currentUserId = meResult.data?.id ?? null;
  const lead = leadResult.data ?? null;
  const error = meResult.error && !meResult.data ? describe(meResult.error) : null;
  const models = modelsResult.data?.models ?? [];
  const modelError = modelsResult.error && !modelsResult.data ? describe(modelsResult.error) : null;
  const settingsBusy = saveLeadSettings.isPending;
  const [saveError, setSaveError] = useState<string | null>(null);
  const settingsError = saveError ?? (leadResult.error && !leadResult.data ? describe(leadResult.error) : null);
  const writable = project.state === "active" && allows(project.role, "write") && currentUserId !== null;

  const saveSettings = async (patch: Pick<LeadSettingsBody, "autoStart" | "model">) => {
    if (!lead || settingsBusy) return;
    try {
      await saveLeadSettings.mutateAsync({ ...patch, expectedVersion: lead.version });
      setSaveError(null);
    } catch (failure) {
      setSaveError(describe(failure));
    }
  };

  return (
    <LeadListLayout composer={<LeadComposer api={api} project={project} currentUserId={currentUserId}
      focusComposerRequest={focusComposerRequest} onComposerFocusHandled={onComposerFocusHandled} />}>
      <div className="mx-auto flex w-full max-w-3xl min-w-0 flex-col gap-4 p-3 sm:px-4">
        {threadList}
        {project.state !== "active" && <p className="text-xs text-muted-foreground">Archived projects are read-only.</p>}
        {error && <ErrorState>{error}</ErrorState>}
        <details className="relative self-start">
          <summary className="min-h-9 cursor-pointer rounded-md border px-3 py-2 text-xs">Your lead settings</summary>
          <div className="absolute left-0 z-10 mt-1 flex w-[min(22rem,calc(100vw-2rem))] flex-col gap-3 rounded-md border bg-background p-3 shadow-lg">
            {!lead && !settingsError && <DelayedPending label="Loading settings…" />}
            {settingsError && <ErrorState>{settingsError}</ErrorState>}
            {modelError && <ErrorState>{modelError}</ErrorState>}
            {lead && lead.ownerUserId === currentUserId && (
              <>
                <label className="flex min-h-10 items-center justify-between gap-3 text-sm">
                  <span>Start delegations automatically</span>
                  <input type="checkbox" checked={lead.autoStart} disabled={!writable || settingsBusy}
                    onChange={(event) => void saveSettings({ autoStart: event.target.checked, model: lead.model })} />
                </label>
                <div className="flex flex-col gap-1 text-sm">
                  <span>Model</span>
                  <ModelSelect value={lead.model ?? undefined} models={models} disabled={!writable || settingsBusy}
                    onChange={(model) => void saveSettings({ autoStart: lead.autoStart, model })} />
                </div>
                <p className="text-[11px] text-muted-foreground">Limits: {lead.maxLivePerThread} live children per thread, {lead.maxLive} per project, {lead.dailyLimit} delegations per day.</p>
              </>
            )}
          </div>
        </details>
      </div>
    </LeadListLayout>
  );
}

function safeResultUrl(summary: string | null): string | null {
  if (!summary) return null;
  const match = /https:\/\/[^\s<>()]+/i.exec(summary);
  if (!match) return null;
  try {
    const url = new URL(match[0]);
    const host = url.hostname.toLowerCase();
    const gitHost = host === "github.com" || host === "gitlab.com" || host.endsWith(".gitlab.com") || host === "bitbucket.org" || host === "dev.azure.com" || host.endsWith(".visualstudio.com");
    if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash || !gitHost) return null;
    return url.href;
  } catch {
    return null;
  }
}

export function StateDot({ state, className = "" }: { state: StateLabel; className?: string }) {
  return (
    <span className={`inline-flex shrink-0 items-center gap-1.5 ${className}`}>
      <span aria-hidden="true" className={`size-2 shrink-0 rounded-full ${STATE_DOT[state.tone]}`} />
      <span>{state.word}</span>
    </span>
  );
}

type DelegationAction = "approve" | "reject" | "stop";

/** Each child session is one step: its state dot and word and its title. A click opens it in the peek panel. */
export function DelegationSteps({ thread, autoStart, canAct, busy, selectedId, onSelect, onAction }: {
  thread: LeadThread;
  autoStart: boolean;
  canAct: boolean;
  busy: boolean;
  selectedId: string | null;
  onSelect: (id: string) => void;
  onAction: (id: string, action: DelegationAction) => void;
}) {
  if (thread.children.length === 0) return null;
  return (
    <section aria-label="Child sessions" className="scrollbar-thin max-h-48 shrink-0 overflow-y-auto border-b border-border bg-background px-2 py-1.5 sm:px-4">
      <ol className="mx-auto flex max-w-[820px] min-w-0 flex-col">
        {thread.children.map((child) => {
          const state = delegationStepState(child);
          return (
            <li key={child.id} className="flex min-w-0 items-center gap-1">
              <button type="button" onClick={() => onSelect(child.id)} aria-pressed={selectedId === child.id}
                className={`flex min-h-9 min-w-0 flex-1 items-center gap-2 rounded-md px-2 text-left text-xs hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${selectedId === child.id ? "bg-accent" : ""}`}>
                <StateDot state={state} className="w-32 text-muted-foreground" />
                <span className="min-w-0 flex-1 truncate font-medium">{child.title}</span>
              </button>
              {canAct && !autoStart && child.state === "proposed" && <>
                <Button size="sm" className="min-h-9" disabled={busy} onClick={() => onAction(child.id, "approve")}>Approve</Button>
                <Button size="sm" variant="ghost" className="min-h-9" disabled={busy} onClick={() => onAction(child.id, "reject")}>Reject</Button>
              </>}
            </li>
          );
        })}
      </ol>
    </section>
  );
}

export function LeadReadOnlyTranscript({ items, speaker = "Lead" }: { items: LeadTranscriptItem[]; speaker?: string }) {
  if (items.length === 0) return <EmptyState>No transcript messages yet.</EmptyState>;
  return (
    <ol aria-label="Read-only transcript" className="flex min-w-0 flex-col gap-2">
      {items.map((item) => item.kind === "tool"
        ? <li key={item.id} className="min-w-0 truncate px-1 text-xs text-muted-foreground">{item.toolName ?? "Tool"} · {item.summary ?? "Tool activity"}</li>
        : (
          <li key={item.id} className={`min-w-0 rounded-md p-2.5 ${item.kind === "user" ? "self-end bg-user" : "border bg-background"}`}>
            <div className="text-[11px] font-medium text-muted-foreground">{item.kind === "assistant" ? speaker : "User"}</div>
            {item.text && <p className="mt-1 whitespace-pre-wrap break-words text-sm">{item.text}</p>}
          </li>
        ))}
    </ol>
  );
}

/** The peek panel of one child session: state, actions, result, pull requests and its transcript. */
export function DelegationPeek({ api, child, projectId, canAct, autoStart, busy, onAction, onClose }: {
  api: OrchestraApi;
  child: LeadDelegation;
  projectId: string;
  canAct: boolean;
  autoStart: boolean;
  busy: boolean;
  onAction: (id: string, action: DelegationAction) => void;
  onClose: () => void;
}) {
  // The child's transcript in the cache: a second peek shows it at once; "Load newer" reads only the newer items.
  const transcript = useQuery({ ...delegationTranscriptQuery(api, child.id), enabled: Boolean(child.childSessionId) });
  const items = transcript.data?.items ?? [];
  const loading = transcript.isFetching;
  const error = transcript.error ? describe(transcript.error) : null;
  const link = safeResultUrl(child.resultSummary);
  const state = delegationStepState(child);
  return (
    <aside aria-label="Child session" className="absolute inset-0 z-20 flex min-h-0 flex-col border-l border-border bg-background shadow-xl lg:static lg:w-[26rem] lg:shrink-0 lg:shadow-none">
      <header className="flex min-h-12 shrink-0 items-center gap-2 border-b border-border px-3">
        <div className="min-w-0 flex-1">
          <h2 className="truncate text-sm font-semibold">{child.title}</h2>
          <StateDot state={state} className="text-[11px] text-muted-foreground" />
        </div>
        <button type="button" onClick={onClose} aria-label="Close child session" title="Close (Esc)" className="rounded-md p-2 text-muted-foreground hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"><X className="size-4" /></button>
      </header>
      <div className="scrollbar-thin flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-3">
        {canAct && <div className="flex flex-wrap items-center gap-2">
          {!autoStart && child.state === "proposed" && <>
            <Button size="sm" className="min-h-10" disabled={busy} onClick={() => onAction(child.id, "approve")}>Approve</Button>
            <Button size="sm" className="min-h-10" disabled={busy} onClick={() => onAction(child.id, "reject")}>Reject</Button>
          </>}
          {child.state === "running" && <Button size="sm" variant="danger" className="min-h-10" disabled={busy} onClick={() => onAction(child.id, "stop")}>Stop</Button>}
          {child.childSessionId && <a className="inline-flex min-h-10 items-center rounded-md px-2 text-xs underline underline-offset-2" href={`#/projects/${encodeURIComponent(projectId)}/sessions/${encodeURIComponent(child.childSessionId)}`}>Open session</a>}
        </div>}
        {child.openRequests.length > 0 && <p role="status" className="rounded-md border border-amber-500/40 bg-amber-500/10 p-2 text-xs font-medium">The child asks {requestKindText(child.openRequests[0]!.kind)}.{canAct ? " Open the session to answer." : ""}</p>}
        {child.resultSummary && <p className="break-words text-xs text-muted-foreground">{child.resultSummary}</p>}
        {link && <a className="inline-flex min-h-10 items-center self-start text-xs underline underline-offset-2" href={link} target="_blank" rel="noreferrer">Open result link</a>}
        {(child.pullRequests ?? []).length > 0 && <div className="text-xs text-muted-foreground"><PullRequestList pullRequests={child.pullRequests} /></div>}
        <section aria-label="Child session transcript" className="flex min-w-0 flex-col gap-2">
          <h3 className="text-[11px] font-semibold">Transcript</h3>
          {error && <ErrorState>{error}</ErrorState>}
          {loading && !transcript.data && <DelayedPending label="Loading the child transcript…" />}
          {child.childSessionId ? <LeadReadOnlyTranscript items={items} speaker="Child" /> : <p className="text-xs text-muted-foreground">The child session has not started.</p>}
          {child.childSessionId && <Button className="min-h-10 self-start" disabled={loading} onClick={() => void transcript.refetch()}>Load newer messages</Button>}
        </section>
      </div>
    </aside>
  );
}

export function LeadReadOnlyContent({ thread, items, loading, error, selectedChildId, onSelectChild }: {
  thread: LeadThread;
  items: LeadTranscriptItem[];
  loading: boolean;
  error: string | null;
  selectedChildId?: string | null;
  onSelectChild?: (id: string) => void;
}) {
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <DelegationSteps thread={thread} autoStart canAct={false} busy={false} selectedId={selectedChildId ?? null}
        onSelect={(id) => onSelectChild?.(id)} onAction={() => {}} />
      <div className="scrollbar-thin min-h-0 flex-1 overflow-y-auto overscroll-contain">
        <div className="mx-auto flex w-full max-w-[820px] min-w-0 flex-col gap-4 p-3 sm:px-4">
          <p className="rounded-md border bg-muted/40 p-3 text-sm">Read-only: this lead uses {thread.ownerName}’s inference.</p>
          {waitingForAnswer(thread) && <p role="status" className="rounded-md border p-3 text-sm">Waiting for an answer from {thread.ownerName} in Sand.</p>}
          <section aria-label="Lead transcript" className="flex min-w-0 flex-col gap-2">
            {error && <ErrorState>{error}</ErrorState>}
            {loading && items.length === 0 && <DelayedPending label="Loading transcript…" />}
            <LeadReadOnlyTranscript items={items} />
          </section>
        </div>
      </div>
    </div>
  );
}

/** What the chat view gives the shell: the current chat for the command menu, and its actions. */
export interface ChatViewHandle {
  run: (action: "stop" | "rename" | "toggle-visibility") => void;
  /** Esc: close the peek panel, else the first press arms and the second stops the lead. */
  escape: () => void;
}

interface MenuItem { label: string; onSelect: () => void; disabled?: boolean; danger?: boolean; hint?: string }

function ChatMenu({ items }: { items: MenuItem[] }) {
  const [open, setOpen] = useState(false);
  const wrapper = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!wrapper.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.stopPropagation();
      setOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [open]);
  if (items.length === 0) return null;
  return (
    <div ref={wrapper} className="relative">
      <Button variant="ghost" className="min-h-10 min-w-10" aria-haspopup="menu" aria-expanded={open} aria-label="Thread actions" title="Thread actions" onClick={() => setOpen((value) => !value)}>
        <MoreHorizontal />
      </Button>
      {open && <div role="menu" aria-label="Thread actions" className="absolute right-0 top-full z-30 mt-1 w-56 rounded-lg border border-border bg-card p-1.5 shadow-xl">
        {items.map((item) => (
          <button key={item.label} type="button" role="menuitem" disabled={item.disabled} onClick={() => { setOpen(false); item.onSelect(); }}
            className={`flex min-h-10 w-full items-center gap-3 rounded-md px-2.5 text-left text-sm hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50 ${item.danger ? "text-danger" : ""}`}>
            <span className="flex-1">{item.label}</span>
            {item.hint && <kbd className="text-[11px] text-muted-foreground">{item.hint}</kbd>}
          </button>
        ))}
      </div>}
    </div>
  );
}

function ChatTitle({ title, canRename, renaming, onStartRename, onRename, onCancel }: {
  title: string;
  canRename: boolean;
  renaming: boolean;
  onStartRename: () => void;
  onRename: (draft: string) => void;
  onCancel: () => void;
}) {
  const [draft, setDraft] = useState(title);
  useEffect(() => { if (renaming) setDraft(title); }, [renaming, title]);
  if (renaming) return (
    <input autoFocus aria-label="Thread title" value={draft} maxLength={200} onChange={(event) => setDraft(event.target.value)}
      onFocus={(event) => event.currentTarget.select()}
      onBlur={() => onRename(draft)}
      onKeyDown={(event) => {
        if (event.key === "Enter") { event.preventDefault(); onRename(draft); }
        else if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); onCancel(); }
      }}
      className="h-7 w-full max-w-xl rounded-md border border-input bg-background px-2 text-sm font-semibold outline-none focus-visible:ring-2 focus-visible:ring-ring" />
  );
  if (!canRename) return <span className="truncate">{title}</span>;
  return (
    <button type="button" onClick={onStartRename} title="Rename thread" className="max-w-full truncate rounded px-1 -mx-1 text-left hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">{title}</button>
  );
}

interface ThreadData {
  project: Project;
  lead: Lead | null;
  thread: LeadThread;
  currentUserId: string;
}

/** Whether a sessions list read at `listedAt` may still lack a session that a page opened at `openedAt` needs. */
function listMayBeOld(listedAt: number, openedAt: number): boolean {
  return listedAt < openedAt;
}

export function LeadThreadPage({ api, projectId, threadId, onChatViewChange, onArchiveChat }: {
  api: OrchestraApi;
  projectId: string;
  threadId: string;
  onChatViewChange?: (chat: RegistryCurrentChat | null, handle: ChatViewHandle | null) => void;
  onArchiveChat?: (chat: RegistryChat) => void;
}) {
  const queryClient = useQueryClient();
  const [signInError, setSignInError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [peekChildId, setPeekChildId] = useState<string | null>(null);
  const [renaming, setRenaming] = useState(false);
  const [stopArmedAt, setStopArmedAt] = useState<number | null>(null);
  const stopArmedRef = useRef<number | null>(null);

  // Every part of the page comes from the cache: a chat that was open (or prefetched from the sidebar) shows at once.
  const meResult = useQuery(meQuery(api));
  const projectResult = useQuery(projectQuery(api, projectId));
  const threadResult = useQuery({
    ...threadQuery(api, threadId),
    // The sidebar's list has the chat already: show it, and read the chat again when that copy is old.
    initialData: () => queryClient.getQueryData<LeadThread[]>(keys.threads(projectId))?.find((thread) => thread.id === threadId),
    initialDataUpdatedAt: () => queryClient.getQueryState(keys.threads(projectId))?.dataUpdatedAt,
  });
  const me = meResult.data;
  const loadedProject = projectResult.data;
  const loadedThread = threadResult.data;
  const mine = me !== undefined && loadedThread !== undefined && loadedThread.ownerUserId === me.id;
  const leadResult = useQuery({ ...leadSettingsQuery(api, projectId), enabled: mine });
  const data: ThreadData | null = me && loadedProject && loadedThread ? { project: loadedProject, thread: loadedThread, lead: leadResult.data ?? null, currentUserId: me.id } : null;
  const loadFailure = [meResult, projectResult, threadResult].find((result) => result.error && result.data === undefined)?.error;
  const error = loadFailure ? describe(loadFailure) : null;
  const loading = data === null && !error;
  const canChangeVisibility = mine && data !== null && data.project.kind === "project" && data.project.state === "active" && allows(data.project.role, "write");
  const sessionId = data?.thread.sessionId ?? null;

  // The person's sessions of the project (the sidebar reads the same list): the chat opens when its session is in it.
  const sandStatus = useQuery({ ...sandStatusQuery(api), enabled: mine && sessionId !== null });
  const sandReady = sandStatus.data ?? (sandStatus.isError ? false : null);
  const sessions = useQuery({ ...sessionsQuery(api, projectId), enabled: sandReady === true && mine && sessionId !== null });
  const [openedAt] = useState(() => Date.now());
  const listed = sessionId ? sessions.data?.find((session) => session.id === sessionId) : undefined;
  // A new chat's session may be missing from a list read before the page opened: read the list once more first.
  const oldList = sessions.data !== undefined && !listed && listMayBeOld(sessions.dataUpdatedAt, openedAt);
  const refetchSessions = sessions.refetch;
  useEffect(() => { if (oldList) void refetchSessions(); }, [oldList, refetchSessions]);
  const access: "checking" | "visible" | "missing" = sessions.data === undefined || oldList ? "checking" : listed ? "visible" : "missing";
  const live = useLiveSnapshot(api, sessionId ?? "", access === "visible");
  const snapshot = live.snapshot ?? null;
  const snapshotError = signInError ?? live.error ?? (sandStatus.error ? describe(sandStatus.error) : null)
    ?? (live.snapshot === null ? "Sand did not return this lead session." : null);
  const resync = live.resync;
  // The chat state of the header: the cached session list entry, which the live stream keeps current (as the sidebar).
  const sessionState: LeadSessionState | null = listed ? { status: listed.status, attention: listed.attention } : null;

  // Read-only chats (another person's lead): the transcript cache, read again every 5 seconds while the chat is open.
  const readOnlyActive = data !== null && !mine && data.thread.state === "open";
  const transcript = useQuery({ ...threadTranscriptQuery(api, threadId), enabled: data !== null && !mine, refetchInterval: readOnlyActive ? 5000 : false });
  const readOnlyItems = transcript.data?.items ?? [];
  const readOnlyLoading = transcript.isFetching;
  const readOnlyError = transcript.error ? describe(transcript.error) : null;
  const refreshReadOnlyTranscript = useCallback(() => { void transcript.refetch(); }, [transcript.refetch]);

  const delegationAction = useDelegationAction(api, { id: threadId, projectId });
  const renameThread = useRenameThread(api);
  const threadVisibility = useThreadVisibility(api);

  const runChildAction = async (id: string, action: DelegationAction) => {
    if (!mine || busyId) return;
    setBusyId(id);
    try {
      // Approve, reject and stop change the step when the server accepts, not before.
      await delegationAction.mutateAsync({ id, action });
      setActionError(null);
    } catch (failure) {
      setActionError(describe(failure));
    } finally {
      setBusyId(null);
    }
  };

  const canStop = mine && access !== "missing" && data?.thread.state === "open" && leadCanStop(sessionState);
  const stopLead = useCallback(async () => {
    if (!canStop || !sessionId) return;
    setStopArmedAt(null);
    stopArmedRef.current = null;
    try {
      await api.sandInterrupt(sessionId);
      setActionError(null);
    } catch (failure) {
      setActionError(describe(failure));
    }
  }, [api, canStop, sessionId]);
  const archive = useCallback(() => {
    if (!mine || !data || data.thread.state === "archived") return;
    onArchiveChat?.({ id: data.thread.id, projectId: data.thread.projectId, title: data.thread.title });
  }, [data, mine, onArchiveChat]);
  const changeVisibility = useCallback(async () => {
    if (!canChangeVisibility || !data || busyId) return;
    setBusyId("visibility");
    try {
      // The header and the sidebar change at once; the old visibility comes back if the server refuses.
      await threadVisibility.mutateAsync({ thread: data.thread, visibility: data.thread.visibility === "project" ? "private" : "project" });
      setActionError(null);
    } catch (failure) {
      setActionError(describe(failure));
    } finally {
      setBusyId(null);
    }
  }, [busyId, canChangeVisibility, data, threadVisibility]);
  const rename = useCallback(async (draft: string) => {
    setRenaming(false);
    if (!data) return;
    const title = renamedTitle(data.thread.title, draft);
    if (title === null) return;
    try {
      await renameThread.mutateAsync({ thread: data.thread, title });
      setActionError(null);
    } catch (failure) {
      setActionError(describe(failure));
    }
  }, [data, renameThread]);
  const canRename = mine && data?.thread.state !== "archived";

  // The second Esc must come within the window; after it the page forgets the first one.
  useEffect(() => {
    if (stopArmedAt === null) return;
    const timer = setTimeout(() => { stopArmedRef.current = null; setStopArmedAt(null); }, ESCAPE_STOP_WINDOW_MS);
    return () => clearTimeout(timer);
  }, [stopArmedAt]);

  const handleRef = useRef<ChatViewHandle>({ run: () => {}, escape: () => {} });
  handleRef.current = {
    run: (action) => {
      if (action === "stop") void stopLead();
      else if (action === "rename") { if (canRename) setRenaming(true); }
      else void changeVisibility();
    },
    escape: () => {
      if (peekChildId) { setPeekChildId(null); return; }
      if (!canStop) return;
      const step = pressEscape(stopArmedRef.current, Date.now());
      stopArmedRef.current = step.armedAt;
      setStopArmedAt(step.armedAt);
      if (step.stop) void stopLead();
    },
  };
  const chatInfo = data ? {
    id: data.thread.id,
    projectId: data.thread.projectId,
    title: data.thread.title,
    canArchive: mine && data.thread.state !== "archived",
    canRename: Boolean(canRename),
    canStop: Boolean(canStop),
    visibility: canChangeVisibility ? data.thread.visibility : null,
  } satisfies RegistryCurrentChat : null;
  const chatKey = chatInfo ? JSON.stringify(chatInfo) : "";
  useEffect(() => {
    if (!onChatViewChange) return;
    onChatViewChange(chatKey ? JSON.parse(chatKey) as RegistryCurrentChat : null, {
      run: (action) => handleRef.current.run(action),
      escape: () => handleRef.current.escape(),
    });
  }, [chatKey, onChatViewChange]);
  useEffect(() => () => onChatViewChange?.(null, null), [onChatViewChange]);

  const back = <a href={`#/projects/${encodeURIComponent(projectId)}/threads`} aria-label="Back to threads" className="flex size-10 items-center justify-center rounded-md hover:bg-accent"><ArrowLeft className="size-5" /></a>;
  if (loading && !data) return <div className="flex h-full min-h-0 flex-col"><PageHeader title="Thread" back={back} /><DelayedPending label="Loading the thread…" className="m-4" /></div>;
  if (error || !data) return <div className="flex h-full min-h-0 flex-col"><PageHeader title="Thread" back={back} /><ErrorState className="m-4">{error ?? "Thread not found."}</ErrorState></div>;

  const { project, lead, thread } = data;
  const state = chatHeaderState(thread, mine ? sessionState : null, access === "missing");
  const projectName = project.kind === "workspace" ? "Workspace" : project.name;
  const menuItems: MenuItem[] = mine ? [
    ...(canRename ? [{ label: "Rename", onSelect: () => setRenaming(true) }] : []),
    ...(access !== "missing" && thread.state === "open" ? [{ label: "Stop the lead", onSelect: () => void stopLead(), disabled: !canStop, hint: "Esc Esc" }] : []),
    ...(thread.state !== "archived" ? [{ label: "Archive", onSelect: archive, danger: true }] : []),
  ] : [];
  const pageHeader = (
    <PageHeader back={back}
      title={<ChatTitle title={thread.title} canRename={Boolean(canRename)} renaming={renaming} onStartRename={() => setRenaming(true)}
        onRename={(draft) => void rename(draft)} onCancel={() => setRenaming(false)} />}
      sub={<span className="inline-flex min-w-0 items-center gap-2"><span className="truncate">{projectName}</span><span aria-hidden="true">·</span><StateDot state={state} /></span>}
      actions={mine
        ? <div className="flex items-center gap-1">
          {canChangeVisibility && <Button variant="outline" className="min-h-10" disabled={busyId !== null}
            aria-keyshortcuts="Shift+S" title={thread.visibility === "project" ? "Make private (Shift+S)" : "Share with project (Shift+S)"}
            onClick={() => void changeVisibility()}>{thread.visibility === "project" ? "Make private" : "Share with project"}</Button>}
          <ChatMenu items={menuItems} />
        </div>
        : <Button variant="outline" className="min-h-10" disabled={readOnlyLoading} onClick={refreshReadOnlyTranscript}>Refresh transcript</Button>} />
  );
  const peekChild = peekChildId ? thread.children.find((child) => child.id === peekChildId) ?? null : null;
  const peek = peekChild && <DelegationPeek key={peekChild.id} api={api} child={peekChild} projectId={project.id} canAct={mine}
    autoStart={lead?.autoStart ?? true} busy={busyId !== null} onAction={(id, action) => void runChildAction(id, action)} onClose={() => setPeekChildId(null)} />;
  const selectChild = (id: string) => setPeekChildId((current) => current === id ? null : id);
  const withPeek = (content: ReactNode) => (
    <div className="relative flex min-h-0 min-w-0 flex-1 overflow-hidden">
      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">{content}</div>
      {peek}
    </div>
  );

  if (!mine) return (
    <div className="flex h-full min-h-0 min-w-0 flex-col overflow-hidden">
      {pageHeader}
      {withPeek(<LeadReadOnlyContent thread={thread} items={readOnlyItems} loading={readOnlyLoading} error={readOnlyError}
        selectedChildId={peekChildId} onSelectChild={selectChild} />)}
    </div>
  );
  if (thread.state === "starting" || !thread.sessionId) return <div className="flex h-full min-h-0 flex-col">{pageHeader}<DelayedPending label="Starting lead session…" className="m-4" /></div>;
  if (sandReady === false) return (
    <div className="flex h-full min-h-0 flex-col">{pageHeader}
      <div className="m-4 flex flex-wrap items-center gap-2 text-sm">
        <span>Sign in to Sand with your own account to watch and prompt the lead session.</span>
        {snapshotError && <ErrorState>{snapshotError}</ErrorState>}
        <Button className="min-h-10" onClick={() => void api.connectSand().then(() => { setSignInError(null); void queryClient.invalidateQueries({ queryKey: keys.sandStatus() }); }).catch((failure) => setSignInError(describe(failure)))}>Sign in to Sand</Button>
      </div>
    </div>
  );
  if (access === "missing") return (
    <div className="flex h-full min-h-0 flex-col">
      {pageHeader}
      <section className="m-4 flex flex-col gap-3 rounded-md border border-danger/40 p-4">
        <div>
          <h2 className="text-sm font-semibold">This thread cannot be opened</h2>
          <p className="mt-1 text-sm text-muted-foreground">Its lead session is not in your Sand sessions for this project. Check that your Sand grant is active and ask an operator to make the Orchestra-created session visible to you.</p>
        </div>
        {actionError && <ErrorState>{actionError}</ErrorState>}
        {thread.state !== "archived" && <Button variant="danger" className="w-fit min-h-10" onClick={archive}>Archive thread</Button>}
      </section>
    </div>
  );
  if (snapshotError) return <div className="flex h-full min-h-0 flex-col">{pageHeader}<ErrorState className="m-4">{snapshotError}</ErrorState></div>;
  if (!snapshot) return <div className="flex h-full min-h-0 flex-col">{pageHeader}<DelayedPending label="Loading lead session…" className="m-4" /></div>;

  const notices = <>
    {stopArmedAt !== null && canStop && <p role="status" className="shrink-0 border-t border-border bg-background px-3 py-1.5 text-center text-xs text-muted-foreground">Press Esc again to stop the lead.</p>}
  </>;
  return (
    <div className="flex h-full min-h-0 min-w-0 flex-col overflow-hidden">
      {pageHeader}
      {actionError && <ErrorState className="mx-3 my-1 shrink-0">{actionError}</ErrorState>}
      {withPeek(<LeadChat key={`${sessionId}:${live.generation}`} api={api} snapshot={snapshot} onResync={resync}
        leadQuestion={thread.openRequests[0]?.kind ?? null} notices={notices}
        beforeTranscript={<DelegationSteps thread={thread} autoStart={lead?.autoStart ?? true} canAct busy={busyId !== null}
          selectedId={peekChildId} onSelect={selectChild} onAction={(id, action) => void runChildAction(id, action)} />} />)}
    </div>
  );
}

function LeadChat({ api, snapshot, onResync, leadQuestion, notices, beforeTranscript }: {
  api: OrchestraApi;
  snapshot: SessionSnapshot;
  onResync: () => void;
  /** The kind of the open request of the lead in Orchestra, shown when the live session has not delivered it yet. */
  leadQuestion: string | null;
  notices: ReactNode;
  beforeTranscript: ReactNode;
}) {
  const queryClient = useQueryClient();
  // The stream's events go into the session store and into the cache: the sidebar, the header and a later visit read them.
  const chatApi = useMemo<SessionChatApi>(() => liveChatApi(api, queryClient), [api, queryClient]);
  // The store is made once per generation (a resync remounts this component with a new key).
  const [initial] = useState(snapshot);
  const store = useSessionStore(initial, chatApi, onResync);
  const modelsResult = useQuery(modelsQuery(api, store.session.harness));
  const models = modelsResult.data?.models ?? [];
  const modelError = modelsResult.error && !modelsResult.data ? describe(modelsResult.error) : null;
  const { status } = store.session;

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
      {modelError && <ErrorState className="shrink-0 px-3 py-1">{modelError}</ErrorState>}
      <SessionConversation store={store} api={chatApi} models={models} beforeTranscript={beforeTranscript}
        requestsAboveComposer composerFixedHeight
        aboveComposer={<>
          {leadQuestion && store.requests.length === 0 && status !== "archived" && <p role="status" className="shrink-0 border-t border-amber-500/40 bg-amber-500/10 px-3 py-2 text-center text-xs">The lead asks {requestKindText(leadQuestion)}. It shows here when the session delivers it.</p>}
          {notices}
        </>} />
    </div>
  );
}
