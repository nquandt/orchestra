import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { allows, type Project, type ThreadDetail } from "@orchestra/orchestra-contract";
import { ArrowLeft, MoreHorizontal, X } from "lucide-react";
import type { SessionSnapshot } from "@orchestra/client-core/types.ts";
import { EmptyState, ErrorState } from "@orchestra/ui-session/components/app-state.tsx";
import { Button } from "@orchestra/ui-session/components/ui/button.tsx";
import { ModelSelect } from "@orchestra/ui-session/components/model-select.tsx";
import { PageColumn, PageHeader } from "./layout.tsx";
import { pageWidth } from "./layout-model.ts";
import { SessionConversation, useSessionStore, type SessionChatApi } from "@orchestra/ui-session/components/session-chat.tsx";
import { userMessageText, type PromptText } from "@orchestra/ui-session/lib/prompt-text.ts";
import type { TranscriptView } from "@orchestra/ui-session/components/transcript.tsx";
import type { Item } from "@orchestra/client-core/types.ts";

type ToolCallItem = Extract<Item, { kind: "tool_call" }>;
import { describe, type OrchestraApi } from "./api.ts";
import { DelayedPending } from "./pending.tsx";
import { keys } from "./query-keys.ts";
import { delegationTranscriptQuery, workItemQuery, leadSettingsQuery, liveChatApi, meQuery, modelsQuery, projectQuery, sandStatusQuery, sessionsQuery, threadQuery, threadTranscriptQuery, useCreateThread, useDelegationAction, useLiveSnapshot, useRenameThread, useSaveLeadSettings, useThreadVisibility } from "./queries.ts";
import type { Lead, LeadDelegation, LeadSettingsBody, LeadThread, LeadTranscriptItem } from "@orchestra/orchestra-contract";
import { leadPromptText, type LeadFirstPrompt } from "@orchestra/orchestra-contract/lead-prompt.ts";
import { leadThreadTitleFromGoal } from "./session-list-model.ts";
import { ThreadKindLabel } from "./session-list.tsx";
import { threadWorkItemHref } from "./thread-kind.ts";
import type { RegistryChat, RegistryCurrentChat } from "./shortcut-registry.ts";
import { chatHeaderState, delegationStepState, ESCAPE_STOP_WINDOW_MS, isLeadTaskTool, leadCanStop, pressEscape, readOnlyRows, renamedTitle, sandboxStateText, STATE_DOT, taskDelegation, THREAD_DETAIL_LEVELS, threadPullRequests, type LeadSessionState, type StateLabel } from "./chat-view-model.ts";
import { usePreferences } from "./use-preferences.ts";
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
      <div className="shrink-0 bg-background pt-3 pb-4"><PageColumn width="reading">{composer}</PageColumn></div>
    </div>
  );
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
    <form onSubmit={createThread} className="flex w-full flex-col gap-2">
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
      <PageColumn width={pageWidth("threads")} className="flex min-w-0 flex-col gap-6 py-6">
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
      </PageColumn>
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
export function DelegationSteps({ thread, autoStart, canAct, busy, selectedId, onSelect, onAction, className = "" }: {
  thread: LeadThread;
  /** For example `panel:hidden`: the context column lists the child sessions on wide screens. */
  className?: string;
  autoStart: boolean;
  canAct: boolean;
  busy: boolean;
  selectedId: string | null;
  onSelect: (id: string) => void;
  onAction: (id: string, action: DelegationAction) => void;
}) {
  if (thread.children.length === 0) return null;
  return (
    <section aria-label="Child sessions" className={`${className} scrollbar-thin max-h-48 shrink-0 overflow-y-auto border-b border-border bg-background px-4 py-2 sm:px-6`}>
      <ol className="mx-auto flex max-w-reading min-w-0 flex-col">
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

/** A transcript read from Orchestra (another person's lead, a child): the role prompt shows only the person's goal. */
export function LeadReadOnlyTranscript({ items, speaker = "Lead", level = "detailed" }: { items: LeadTranscriptItem[]; speaker?: string; level?: ThreadDetail }) {
  const [openSteps, setOpenSteps] = useState<ReadonlySet<string>>(() => new Set());
  const rows = useMemo(() => readOnlyRows(items, level), [items, level]);
  if (rows.length === 0) return <EmptyState>No transcript messages yet.</EmptyState>;
  const toolLine = (item: Extract<LeadTranscriptItem, { kind: "tool" }>) =>
    <li key={item.id} className="min-w-0 truncate px-1 text-xs text-muted-foreground">{item.toolName ?? "Tool"} · {item.summary ?? "Tool activity"}</li>;
  return (
    <ol aria-label="Read-only transcript" className="flex min-w-0 flex-col gap-2">
      {rows.map((row) => {
        if (row.type === "steps") {
          const open = openSteps.has(row.key);
          const count = row.items.length;
          return <li key={row.key} className="min-w-0">
            <button type="button" aria-expanded={open} className="rounded px-1 text-xs text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              onClick={() => setOpenSteps((current) => { const next = new Set(current); if (open) next.delete(row.key); else next.add(row.key); return next; })}>
              {`${count} ${count === 1 ? "step" : "steps"} · ${open ? "hide" : "show"}`}
            </button>
            {open && <ol className="mt-1 flex flex-col gap-1">{row.items.map((step) => step.kind === "tool" ? toolLine(step) : null)}</ol>}
          </li>;
        }
        const item = row.item;
        if (item.kind === "tool") return toolLine(item);
        return (
          <li key={item.id} className={`min-w-0 rounded-md p-2.5 ${item.kind === "user" ? "self-end bg-user" : "border bg-background"}`}>
            <div className="text-[11px] font-medium text-muted-foreground">{item.kind === "assistant" ? speaker : "User"}</div>
            {item.text && <p className="mt-1 whitespace-pre-wrap break-words text-sm">{item.text}</p>}
          </li>
        );
      })}
    </ol>
  );
}

/** The detail switch of the thread header: Compact, Detailed or Verbose (the `threadDetail` preference of the project). */
function DetailSwitch({ value, onChange }: { value: ThreadDetail; onChange: (level: ThreadDetail) => void }) {
  return (
    <div role="radiogroup" aria-label="Detail" className="hidden items-center rounded-md border border-border p-0.5 sm:flex">
      {THREAD_DETAIL_LEVELS.map((level) => (
        <button key={level.id} type="button" role="radio" aria-checked={value === level.id} onClick={() => onChange(level.id)}
          className={`min-h-8 rounded px-2 text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${value === level.id ? "bg-accent font-medium text-foreground" : "text-muted-foreground hover:text-foreground"}`}>
          {level.label}
        </button>
      ))}
    </div>
  );
}

/** The card of a delegation in the transcript (Detailed and Verbose): the task, its agent run and pull requests. */
function TaskCard({ child, onOpen }: { child: LeadDelegation; onOpen: (id: string) => void }) {
  const state = delegationStepState(child);
  const pullRequests = child.pullRequests ?? [];
  return (
    <div className="my-1 flex min-w-0 flex-col gap-1.5 rounded-md border border-border bg-background p-2.5 text-xs">
      <div className="flex min-w-0 items-center gap-2">
        <span className="shrink-0 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">Task</span>
        <span className="min-w-0 flex-1 truncate text-sm font-medium">{child.title}</span>
      </div>
      <button type="button" onClick={() => onOpen(child.id)} className="flex min-h-8 items-center gap-2 self-start rounded px-1 -mx-1 text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
        <span>Agent run</span><StateDot state={state} />
      </button>
      {pullRequests.length > 0 && <div className="text-muted-foreground"><PullRequestList pullRequests={pullRequests} /></div>}
    </div>
  );
}

/** The right column of a thread on wide screens: its project, work item, pull requests, agent runs and sandbox. */
function ThreadContextColumn({ api, project, thread, session, selectedId, onSelect }: {
  api: OrchestraApi;
  project: Project;
  thread: LeadThread;
  /** The lead's Sand session, when the page has it (the person's own thread). */
  session: { status: LeadSessionState["status"]; sandboxId?: string } | null;
  selectedId: string | null;
  onSelect: (id: string) => void;
}) {
  const workItemHref = threadWorkItemHref(thread);
  const workItem = useQuery({ ...workItemQuery(api, thread.projectId, thread.workItemId ?? ""), enabled: workItemHref !== null });
  const pullRequests = threadPullRequests(thread);
  const projectName = project.kind === "workspace" ? "Workspace" : project.name;
  const heading = "text-[11px] font-semibold uppercase tracking-wide text-muted-foreground";
  return (
    <aside aria-label="Thread context" className="scrollbar-thin hidden w-72 shrink-0 flex-col gap-6 overflow-y-auto border-l border-border bg-background p-4 text-xs panel:flex">
      <h2 className="type-section-title">Thread context</h2>
      <section className="flex flex-col gap-1">
        <h3 className={heading}>Project</h3>
        <a href={`#/projects/${encodeURIComponent(project.id)}/overview`} className="truncate text-sm underline-offset-2 hover:underline">{projectName}</a>
      </section>
      <section className="flex flex-col gap-1">
        <h3 className={heading}>Work item</h3>
        {workItemHref
          ? <a href={workItemHref} className="text-sm underline-offset-2 hover:underline">{workItem.data?.title ?? "Open the work item"}</a>
          : <p className="text-muted-foreground">A quick thread: no work item.</p>}
      </section>
      <section className="flex flex-col gap-1">
        <h3 className={heading}>Pull requests</h3>
        {pullRequests.length > 0 ? <PullRequestList pullRequests={pullRequests} /> : <p className="text-muted-foreground">None yet.</p>}
      </section>
      <section className="flex flex-col gap-1">
        <h3 className={heading}>Agent runs</h3>
        {thread.children.length === 0 ? <p className="text-muted-foreground">None yet.</p> : <ol className="flex flex-col">
          {thread.children.map((child) => (
            <li key={child.id}>
              <button type="button" onClick={() => onSelect(child.id)} aria-pressed={selectedId === child.id}
                className={`flex min-h-8 w-full min-w-0 items-center gap-2 rounded-md px-1.5 text-left hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${selectedId === child.id ? "bg-accent" : ""}`}>
                <span className="min-w-0 flex-1 truncate">{child.title}</span>
                <StateDot state={delegationStepState(child)} className="text-muted-foreground" />
              </button>
            </li>
          ))}
        </ol>}
      </section>
      <section className="flex flex-col gap-1">
        <h3 className={heading}>Sandbox</h3>
        {thread.sandboxName && <code className="truncate">{thread.sandboxName}</code>}
        <p className="text-muted-foreground">{sandboxStateText(thread, session)}</p>
      </section>
    </aside>
  );
}

/** The peek panel of one child session: state, actions, result, pull requests and its transcript. */
export function DelegationPeek({ api, child, projectId, canAct, autoStart, busy, overlay = false, onAction, onClose }: {
  api: OrchestraApi;
  /** In the thread pane: the peek covers the thread at every width (the pane has no room for a column). */
  overlay?: boolean;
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
    <aside aria-label="Child session" className={`absolute inset-y-0 right-0 z-20 flex min-h-0 w-full flex-col border-l border-border bg-background shadow-xl sm:w-[26rem] ${overlay ? "" : "panel:static panel:shrink-0 panel:shadow-none"}`}>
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

export function LeadReadOnlyContent({ thread, items, loading, error, selectedChildId, onSelectChild, level = "detailed", inPane = false }: {
  thread: LeadThread;
  /** In the thread pane there is no context column: the steps show above the transcript at every width. */
  inPane?: boolean;
  level?: ThreadDetail;
  items: LeadTranscriptItem[];
  loading: boolean;
  error: string | null;
  selectedChildId?: string | null;
  onSelectChild?: (id: string) => void;
}) {
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <DelegationSteps thread={thread} autoStart canAct={false} busy={false} selectedId={selectedChildId ?? null}
        onSelect={(id) => onSelectChild?.(id)} onAction={() => {}} className={inPane ? "" : "panel:hidden"} />
      <div className="scrollbar-thin min-h-0 flex-1 overflow-y-auto overscroll-contain">
        <PageColumn width="reading" className="flex min-w-0 flex-col gap-4 py-4">
          <p className="rounded-md border bg-muted/40 p-3 text-sm">Read-only: this lead uses {thread.ownerName}’s inference.</p>
          {waitingForAnswer(thread) && <p role="status" className="rounded-md border p-3 text-sm">Waiting for an answer from {thread.ownerName} in Sand.</p>}
          <section aria-label="Lead transcript" className="flex min-w-0 flex-col gap-2">
            {error && <ErrorState>{error}</ErrorState>}
            {loading && items.length === 0 && <DelayedPending label="Loading transcript…" />}
            <LeadReadOnlyTranscript items={items} level={level} />
          </section>
        </PageColumn>
      </div>
    </div>
  );
}

/** What the chat view gives the shell: the current chat for the command menu, and its actions. */
export interface ChatViewHandle {
  run: (action: "stop" | "rename" | "toggle-visibility") => void;
  /** Esc: close the peek panel, else the first press arms and the second stops the lead. */
  escape: () => void;
  /** Close the peek panel of a child: false when none is open (Esc in the thread pane then closes the pane). */
  closePeek: () => boolean;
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

export function LeadThreadPage({ api, projectId, threadId, pane = null, onChatViewChange, onArchiveChat }: {
  api: OrchestraApi;
  /**
   * The thread as the second pane of a list (from 1920 px): its header has Open full page and Close, and the thread
   * context column folds into the thread (its steps above the transcript), as on a narrow screen.
   */
  pane?: { fullPageHref: string; onClose: () => void } | null;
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

  // The detail level of the transcript: the project's `threadDetail`; the header switch saves it for the project.
  const preferences = usePreferences(api, projectId);
  const level = preferences.preferences.threadDetail;
  const savePreferences = preferences.save;
  const setLevel = useCallback((next: ThreadDetail) => { void savePreferences({ threadDetail: next }, projectId).catch(() => undefined); }, [savePreferences, projectId]);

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

  const handleRef = useRef<ChatViewHandle>({ run: () => {}, escape: () => {}, closePeek: () => false });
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
    closePeek: () => {
      if (!peekChildId) return false;
      setPeekChildId(null);
      return true;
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
      closePeek: () => handleRef.current.closePeek(),
    });
  }, [chatKey, onChatViewChange]);
  useEffect(() => () => onChatViewChange?.(null, null), [onChatViewChange]);

  const back = pane ? undefined : <a href={`#/projects/${encodeURIComponent(projectId)}/threads`} aria-label="Back to threads" className="flex size-10 items-center justify-center rounded-md hover:bg-accent"><ArrowLeft className="size-5" /></a>;
  const paneControls = pane && <>
    <a href={pane.fullPageHref} title="Open full page" className="rounded px-1 text-[13px] text-info hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">Open full page</a>
    <button type="button" aria-label="Close" title="Close (Esc)" onClick={pane.onClose} className="flex size-8 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"><X className="size-4" /></button>
  </>;
  if (loading && !data) return <div className="flex h-full min-h-0 flex-col"><PageHeader width="reading" title="Thread" back={back} actions={paneControls} /><PageColumn width="reading" className="py-4"><DelayedPending label="Loading the thread…" /></PageColumn></div>;
  if (error || !data) return <div className="flex h-full min-h-0 flex-col"><PageHeader width="reading" title="Thread" back={back} actions={paneControls} /><PageColumn width="reading" className="py-4"><ErrorState>{error ?? "Thread not found."}</ErrorState></PageColumn></div>;

  const { project, lead, thread } = data;
  const state = chatHeaderState(thread, mine ? sessionState : null, access === "missing");
  const projectName = project.kind === "workspace" ? "Workspace" : project.name;
  const workItemHref = threadWorkItemHref(thread);
  const menuItems: MenuItem[] = mine ? [
    ...(canRename ? [{ label: "Rename", onSelect: () => setRenaming(true) }] : []),
    ...(access !== "missing" && thread.state === "open" ? [{ label: "Stop the lead", onSelect: () => void stopLead(), disabled: !canStop, hint: "Esc Esc" }] : []),
    ...(thread.state !== "archived" ? [{ label: "Archive", onSelect: archive, danger: true }] : []),
  ] : [];
  const pageHeader = (
    <PageHeader width="reading" back={back}
      title={<ChatTitle title={thread.title} canRename={Boolean(canRename)} renaming={renaming} onStartRename={() => setRenaming(true)}
        onRename={(draft) => void rename(draft)} onCancel={() => setRenaming(false)} />}
      sub={<span className="inline-flex min-w-0 items-center gap-2"><span className="truncate">{projectName}</span><span aria-hidden="true">·</span><StateDot state={state} />
        <ThreadKindLabel thread={thread} />
        {workItemHref && <a href={workItemHref} className="shrink-0 underline-offset-2 hover:text-foreground hover:underline">Work item</a>}</span>}
      actions={mine
        ? <div className="flex items-center gap-1">
          <DetailSwitch value={level} onChange={setLevel} />
          {canChangeVisibility && <Button variant="outline" className="min-h-10" disabled={busyId !== null}
            aria-keyshortcuts="Shift+S" title={thread.visibility === "project" ? "Make private (Shift+S)" : "Share with project (Shift+S)"}
            onClick={() => void changeVisibility()}>{thread.visibility === "project" ? "Make private" : "Share with project"}</Button>}
          <ChatMenu items={menuItems} />
          {paneControls}
        </div>
        : <div className="flex items-center gap-1">
          <DetailSwitch value={level} onChange={setLevel} />
          <Button variant="outline" className="min-h-10" disabled={readOnlyLoading} onClick={refreshReadOnlyTranscript}>Refresh transcript</Button>
          {paneControls}
        </div>} />
  );
  const peekChild = peekChildId ? thread.children.find((child) => child.id === peekChildId) ?? null : null;
  const peek = peekChild && <DelegationPeek key={peekChild.id} api={api} child={peekChild} projectId={project.id} canAct={mine}
    autoStart={lead?.autoStart ?? true} busy={busyId !== null} overlay={pane !== null} onAction={(id, action) => void runChildAction(id, action)} onClose={() => setPeekChildId(null)} />;
  const selectChild = (id: string) => setPeekChildId((current) => current === id ? null : id);
  const contextColumn = <ThreadContextColumn api={api} project={project} thread={thread}
    session={mine && listed ? { status: listed.status, sandboxId: listed.sandboxId } : null} selectedId={peekChildId} onSelect={selectChild} />;
  // The peek of a child replaces the context column while it is open.
  const withPeek = (content: ReactNode) => (
    <div className="relative flex min-h-0 min-w-0 flex-1 overflow-hidden">
      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">{content}</div>
      {peek ?? (pane ? null : contextColumn)}
    </div>
  );

  if (!mine) return (
    <div className="flex h-full min-h-0 min-w-0 flex-col overflow-hidden">
      {pageHeader}
      {withPeek(<LeadReadOnlyContent thread={thread} items={readOnlyItems} loading={readOnlyLoading} error={readOnlyError}
        selectedChildId={peekChildId} onSelectChild={selectChild} level={level} inPane={pane !== null} />)}
    </div>
  );
  if (thread.state === "starting" || !thread.sessionId) return <div className="flex h-full min-h-0 flex-col">{pageHeader}<PageColumn width="reading" className="py-4"><DelayedPending label="Starting lead session…" /></PageColumn></div>;
  if (sandReady === false) return (
    <div className="flex h-full min-h-0 flex-col">{pageHeader}
      <PageColumn width="reading" className="flex flex-wrap items-center gap-2 py-4 text-sm">
        <span>Sign in to Sand with your own account to watch and prompt the lead session.</span>
        {snapshotError && <ErrorState>{snapshotError}</ErrorState>}
        <Button className="min-h-10" onClick={() => void api.connectSand().then(() => { setSignInError(null); void queryClient.invalidateQueries({ queryKey: keys.sandStatus() }); }).catch((failure) => setSignInError(describe(failure)))}>Sign in to Sand</Button>
      </PageColumn>
    </div>
  );
  if (access === "missing") return (
    <div className="flex h-full min-h-0 flex-col">
      {pageHeader}
      <PageColumn width="reading" className="py-4"><section className="flex flex-col gap-3 rounded-md border border-danger/40 p-4">
        <div>
          <h2 className="type-section-title">This thread cannot be opened</h2>
          <p className="mt-1 text-sm text-muted-foreground">Its lead session is not in your Sand sessions for this project. Check that your Sand grant is active and ask an operator to make the Orchestra-created session visible to you.</p>
        </div>
        {actionError && <ErrorState>{actionError}</ErrorState>}
        {thread.state !== "archived" && <Button variant="danger" className="w-fit min-h-10" onClick={archive}>Archive thread</Button>}
      </section></PageColumn>
    </div>
  );
  if (snapshotError) return <div className="flex h-full min-h-0 flex-col">{pageHeader}<PageColumn width="reading" className="py-4"><ErrorState>{snapshotError}</ErrorState></PageColumn></div>;
  if (!snapshot) return <div className="flex h-full min-h-0 flex-col">{pageHeader}<PageColumn width="reading" className="py-4"><DelayedPending label="Loading lead session…" /></PageColumn></div>;

  const notices = <>
    {stopArmedAt !== null && canStop && <p role="status" className="shrink-0 border-t border-border bg-background px-3 py-1.5 text-center text-xs text-muted-foreground">Press Esc again to stop the lead.</p>}
  </>;
  return (
    <div className="flex h-full min-h-0 min-w-0 flex-col overflow-hidden">
      {pageHeader}
      {actionError && <ErrorState className="mx-3 my-1 shrink-0">{actionError}</ErrorState>}
      {withPeek(<LeadChat key={`${sessionId}:${live.generation}`} api={api} snapshot={snapshot} onResync={resync}
        leadQuestion={thread.openRequests[0]?.kind ?? null} notices={notices} level={level} delegations={thread.children} onOpenChild={selectChild}
        firstPrompt={{ firstPromptId: thread.firstPromptId ?? null, ...(thread.initialPrompt !== undefined ? { initialPrompt: thread.initialPrompt } : {}) }}
        beforeTranscript={<DelegationSteps thread={thread} autoStart={lead?.autoStart ?? true} canAct busy={busyId !== null} className={pane ? "" : "panel:hidden"}
          selectedId={peekChildId} onSelect={selectChild} onAction={(id, action) => void runChildAction(id, action)} />} />)}
    </div>
  );
}

function isTaskCall(item: ToolCallItem): boolean {
  return isLeadTaskTool(item.name);
}

function LeadChat({ api, snapshot, onResync, leadQuestion, notices, beforeTranscript, level, delegations, onOpenChild, firstPrompt }: {
  api: OrchestraApi;
  /** The role prompt of the thread: it shows as the person's request in the transcript, the queue and a failure. */
  firstPrompt: LeadFirstPrompt;
  level: ThreadDetail;
  /** The child sessions of the thread: each delegation in the transcript shows as the card of its child. */
  delegations: readonly LeadDelegation[];
  onOpenChild: (id: string) => void;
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
  // The view of the transcript: the detail level, the role prompt hidden, and a delegation as its task card.
  const childrenRef = useRef(delegations);
  childrenRef.current = delegations;
  const openRef = useRef(onOpenChild);
  openRef.current = onOpenChild;
  const childrenKey = delegations.map((child) => `${child.id}:${child.state}:${child.pullRequests?.length ?? 0}`).join(",");
  const { firstPromptId, initialPrompt } = firstPrompt;
  const promptText = useMemo<PromptText>(() => (prompt) => leadPromptText(prompt.text, {
    promptId: prompt.promptId,
    thread: { firstPromptId, ...(initialPrompt !== undefined ? { initialPrompt } : {}) },
  }), [firstPromptId, initialPrompt]);
  const view = useMemo<TranscriptView>(() => ({
    level,
    isTask: isTaskCall,
    userText: (item) => userMessageText(item, promptText),
    renderTask: (item) => {
      const child = taskDelegation(item.detail, childrenRef.current);
      return child ? <TaskCard child={child} onOpen={(id) => openRef.current(id)} /> : null;
    },
    // childrenKey: a new card state renders the rows again.
  }), [level, childrenKey, promptText]);

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
      {modelError && <ErrorState className="shrink-0 px-3 py-1">{modelError}</ErrorState>}
      <SessionConversation store={store} api={chatApi} models={models} beforeTranscript={beforeTranscript} view={view} promptText={promptText}
        requestsAboveComposer composerFixedHeight requestsTitle="The lead asks you"
        aboveComposer={<>
          {leadQuestion && store.requests.length === 0 && status !== "archived" && <p role="status" className="shrink-0 border-t border-amber-500/40 bg-amber-500/10 px-3 py-2 text-center text-xs">The lead asks {requestKindText(leadQuestion)}. It shows here when the session delivers it.</p>}
          {notices}
        </>} />
    </div>
  );
}
