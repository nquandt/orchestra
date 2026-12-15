import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import { allows, type Project } from "@orchestra/orchestra-contract";
import { ArrowLeft } from "lucide-react";
import type { ModelChoice, SessionSnapshot, SessionSummary } from "@orchestra/client-core/types.ts";
import { EmptyState, ErrorState, LoadingState } from "@orchestra/ui-session/components/app-state.tsx";
import { Button } from "@orchestra/ui-session/components/ui/button.tsx";
import { ModelSelect } from "@orchestra/ui-session/components/model-select.tsx";
import { PageHeader } from "@orchestra/ui-session/components/settings-page.tsx";
import { SessionConversation, useSessionStore, type SessionChatApi } from "@orchestra/ui-session/components/session-chat.tsx";
import { relTime } from "@orchestra/ui-session/lib/utils.ts";
import { describe, type OrchestraApi } from "./api.ts";
import type { Lead, LeadDelegation, LeadSettingsBody, LeadThread, LeadThreadListQuery, LeadTranscriptItem } from "@orchestra/orchestra-contract";
import { requestKindText } from "./requests.tsx";
import { PullRequestList } from "./submission.tsx";

interface LeadPreview {
  status: "needs you" | "running" | "failed" | "ended";
  line: string;
}

function threadStatus(thread: LeadThread, session?: SessionSummary): LeadPreview["status"] {
  if (thread.state === "archived" || session?.status === "archived") return "ended";
  if (session?.status === "failed") return "failed";
  if (session && session.attention !== "none") return "needs you";
  if (thread.children.some((child) => child.state === "proposed")) return "needs you";
  if (waitingForAnswer(thread)) return "needs you";
  if (thread.children.some((child) => child.state === "failed")) return "failed";
  return "running";
}

/** The lead or one of its running children waits for an answer in Sand (Sand 0.33.0 or later). */
function waitingForAnswer(thread: LeadThread): boolean {
  return thread.openRequests.length > 0 || thread.children.some((child) => child.openRequests.length > 0);
}

function lastLeadLine(items: LeadTranscriptItem[]): string {
  for (let index = items.length - 1; index >= 0; index--) {
    const item = items[index]!;
    if (item.kind === "assistant" && item.text?.trim()) return item.text.trim();
  }
  return "No lead message yet";
}


const statusStyles: Record<LeadPreview["status"], string> = {
  "needs you": "bg-amber-500",
  running: "bg-emerald-500",
  failed: "bg-danger",
  ended: "bg-muted-foreground",
};

export function LeadListLayout({ children, composer }: { children: ReactNode; composer: ReactNode }) {
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-x-hidden">
      <div className="scrollbar-thin min-h-0 min-w-0 flex-1 overflow-y-auto overscroll-contain">{children}</div>
      <div className="shrink-0 border-t border-border bg-background pb-safe">{composer}</div>
    </div>
  );
}

export function LeadOwnerFilterControl({ value, onChange }: { value: LeadThreadListQuery["owner"]; onChange: (value: LeadThreadListQuery["owner"]) => void }) {
  return (
    <div role="group" aria-label="Thread owner filter" className="inline-flex shrink-0 rounded-md border p-0.5">
      <button type="button" aria-pressed={value === "me"} onClick={() => onChange("me")}
        className={`min-h-8 rounded px-2 text-xs ${value === "me" ? "bg-accent font-medium" : "text-muted-foreground"}`}>Mine</button>
      <button type="button" aria-pressed={value === "all"} onClick={() => onChange("all")}
        className={`min-h-8 rounded px-2 text-xs ${value === "all" ? "bg-accent font-medium" : "text-muted-foreground"}`}>All</button>
    </div>
  );
}

export function LeadThreadRows({ projectId, threads, previews, currentUserId }: {
  projectId: string;
  threads: LeadThread[];
  previews: ReadonlyMap<string, LeadPreview>;
  currentUserId: string | null;
}) {
  const orderedThreads = [...threads].sort((a, b) => {
    const aWaiting = (previews.get(a.id)?.status ?? threadStatus(a)) === "needs you";
    const bWaiting = (previews.get(b.id)?.status ?? threadStatus(b)) === "needs you";
    if (aWaiting !== bWaiting) return aWaiting ? -1 : 1;
    return Date.parse(b.lastActivityAt) - Date.parse(a.lastActivityAt);
  });
  if (threads.length === 0) return <EmptyState>Start a thread to give your lead a goal.</EmptyState>;
  return (
    <ul className="divide-y rounded-md border">
      {orderedThreads.map((thread) => {
        const preview = previews.get(thread.id) ?? { status: threadStatus(thread), line: "No lead message yet" };
        const timestamp = Date.parse(thread.lastActivityAt);
        const activityTime = Number.isFinite(timestamp) ? relTime(timestamp) : thread.lastActivityAt;
        return (
          <li key={thread.id} className="min-w-0">
            <a href={`#/projects/${encodeURIComponent(projectId)}/lead/${encodeURIComponent(thread.id)}`}
              className="block min-h-16 min-w-0 px-3 py-3 hover:bg-accent/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
              <div className="flex min-w-0 items-center gap-2">
                <span aria-label={preview.status} title={preview.status} className={`size-2 shrink-0 rounded-full ${statusStyles[preview.status]}`} />
                <span className="min-w-0 flex-1 break-words text-sm font-medium">{thread.title}</span>
                <time className="shrink-0 text-[11px] text-muted-foreground" dateTime={thread.lastActivityAt}>{activityTime}</time>
              </div>
              <p className="mt-1 line-clamp-2 break-words pl-4 text-xs text-muted-foreground">{preview.line}</p>
              <p className="mt-1 pl-4 text-[11px] text-muted-foreground">{thread.children.length} {thread.children.length === 1 ? "child" : "children"} · {preview.status} · {thread.ownerName}{thread.ownerUserId === currentUserId ? " (you)" : ""}</p>
            </a>
          </li>
        );
      })}
    </ul>
  );
}

export function LeadProjectPage({ api, project, focusComposerRequest = null, onComposerFocusHandled }: {
  api: OrchestraApi;
  project: Project;
  focusComposerRequest?: number | null;
  onComposerFocusHandled?: (request: number) => void;
}) {
  const [lead, setLead] = useState<Lead | null>(null);
  const [threads, setThreads] = useState<LeadThread[] | null>(null);
  const [currentUserId, setCurrentUserId] = useState<string | null>(null);
  const [ownerFilter, setOwnerFilter] = useState<LeadThreadListQuery["owner"]>("all");
  const [previews, setPreviews] = useState<Map<string, LeadPreview>>(new Map());
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [models, setModels] = useState<ModelChoice[]>([]);
  const [modelError, setModelError] = useState<string | null>(null);
  const [settingsBusy, setSettingsBusy] = useState(false);
  const [settingsError, setSettingsError] = useState<string | null>(null);
  const [title, setTitle] = useState("");
  const [prompt, setPrompt] = useState("");
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const writable = project.state === "active" && allows(project.role, "write") && currentUserId !== null;
  const promptRef = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (focusComposerRequest === null || !promptRef.current) return;
    promptRef.current.focus();
    onComposerFocusHandled?.(focusComposerRequest);
  }, [focusComposerRequest, onComposerFocusHandled]);

  const reload = useCallback(async () => {
    setLoading(true);
    try {
      const [nextThreads, me] = await Promise.all([api.leadThreads(project.id, ownerFilter), api.me()]);
      setThreads(nextThreads);
      setCurrentUserId(me.id);
      setError(null);
      try {
        const nextLead = await api.lead(project.id);
        setLead(nextLead);
        setSettingsError(null);
      } catch (failure) {
        setLead(null);
        setSettingsError(describe(failure));
      }
    } catch (failure) {
      setError(describe(failure));
    } finally {
      setLoading(false);
    }
  }, [api, ownerFilter, project.id]);

  useEffect(() => {
    void reload();
    const onFocus = () => void reload();
    window.addEventListener("focus", onFocus);
    let unsubscribe: (() => void) | undefined;
    if (api.sandSessionConfigured) {
      try { unsubscribe = api.subscribeSandSessions(() => void reload()); } catch { /* The transcript API remains available without a Sand browser session. */ }
    }
    return () => { window.removeEventListener("focus", onFocus); unsubscribe?.(); };
  }, [api, reload]);

  useEffect(() => {
    let live = true;
    void Promise.resolve().then(() => api.sandModels("omp")).then((result) => { if (live) { setModels(result.models); setModelError(null); } }, (failure) => {
      if (live) setModelError(describe(failure));
    });
    return () => { live = false; };
  }, [api]);

  useEffect(() => {
    let live = true;
    if (!threads || !currentUserId) return;
    void (async () => {
      const ownSessions = new Map<string, SessionSummary>();
      if (threads.some((thread) => thread.ownerUserId === currentUserId && thread.sessionId)) {
        try {
          if (await api.sandAvailable()) {
            const sessions = await api.projectSessions(project.id);
            for (const session of sessions) ownSessions.set(session.id, session);
          }
        } catch { /* Read-only transcripts still provide previews if Sand is unavailable. */ }
      }
      const values = await Promise.all(threads.map(async (thread): Promise<[string, LeadPreview]> => {
        if (!thread.sessionId) return [thread.id, { status: threadStatus(thread), line: "Lead session is starting" }];
        try {
          const transcript = await api.leadTranscript(thread.id);
          const ownSession = thread.ownerUserId === currentUserId ? ownSessions.get(thread.sessionId) : undefined;
          return [thread.id, { status: threadStatus(thread, ownSession), line: lastLeadLine(transcript.items) }];
        } catch {
          return [thread.id, { status: threadStatus(thread), line: "Lead transcript is unavailable" }];
        }
      }));
      if (live) setPreviews(new Map(values));
    })().catch((failure) => { if (live) setError(describe(failure)); });
    return () => { live = false; };
  }, [api, currentUserId, project.id, threads]);

  const saveSettings = async (patch: Pick<LeadSettingsBody, "autoStart" | "model">) => {
    if (!lead || settingsBusy) return;
    setSettingsBusy(true);
    try {
      const updated = await api.saveLeadSettings(project.id, { ...patch, expectedVersion: lead.version });
      setLead(updated);
      setSettingsError(null);
    } catch (failure) {
      setSettingsError(describe(failure));
    } finally {
      setSettingsBusy(false);
    }
  };

  const createThread = async (event: FormEvent) => {
    event.preventDefault();
    if (!prompt.trim() || creating || !writable) return;
    setCreating(true);
    setCreateError(null);
    try {
      const thread = await api.createLeadThread(project.id, {
        clientThreadId: crypto.randomUUID(),
        ...(title.trim() ? { title: title.trim() } : {}),
        prompt: prompt.trim(),
      });
      location.hash = `#/projects/${encodeURIComponent(project.id)}/lead/${encodeURIComponent(thread.id)}`;
    } catch (failure) {
      setCreateError(describe(failure));
    } finally {
      setCreating(false);
    }
  };

  const composer = (
    <form onSubmit={createThread} className="mx-auto flex w-full max-w-3xl flex-col gap-2 p-3 sm:px-4">
      {createError && <ErrorState>{createError}</ErrorState>}
      <label className="sr-only" htmlFor="lead-title">Thread title (optional)</label>
      <input id="lead-title" value={title} onChange={(event) => setTitle(event.target.value)} maxLength={200} disabled={!writable || creating}
        placeholder="Thread title (optional)" className="min-h-9 min-w-0 rounded-md border border-input bg-background px-3 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring" />
      <div className="flex min-w-0 items-end gap-2">
        <label className="sr-only" htmlFor="lead-prompt">What should the lead work on?</label>
        <textarea ref={promptRef} id="lead-prompt" value={prompt} onChange={(event) => setPrompt(event.target.value)} maxLength={16 * 1024} rows={2}
          disabled={!writable || creating} placeholder="Give the lead a goal…" className="min-h-11 min-w-0 flex-1 resize-y rounded-md border border-input bg-background px-3 py-2 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring" />
        <Button type="submit" variant="default" size="lg" disabled={!writable || creating || !prompt.trim()}>{creating ? "Starting…" : "Start"}</Button>
      </div>
    </form>
  );

  return (
    <LeadListLayout composer={composer}>
      <div className="mx-auto flex w-full max-w-3xl min-w-0 flex-col gap-4 p-3 sm:px-4">
        <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-semibold">Lead threads</h2>
          <div className="flex min-w-0 items-center gap-2">
            <LeadOwnerFilterControl value={ownerFilter} onChange={setOwnerFilter} />
            <details className="relative shrink-0">
              <summary className="min-h-9 cursor-pointer rounded-md border px-3 py-2 text-xs">Your lead settings</summary>
              <div className="absolute right-0 z-10 mt-1 flex w-[min(22rem,calc(100vw-2rem))] flex-col gap-3 rounded-md border bg-background p-3 shadow-lg">
                {!lead && !settingsError && <LoadingState label="Loading settings…" />}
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
        </div>
        {project.state !== "active" && <p className="text-xs text-muted-foreground">Archived projects are read-only.</p>}
        {error && <ErrorState>{error}</ErrorState>}
        {loading && !threads ? <LoadingState label="Loading lead threads…" /> : threads
          ? <LeadThreadRows projectId={project.id} threads={threads} previews={previews} currentUserId={currentUserId} />
          : !error && <LoadingState label="Loading lead threads…" />}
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

function DelegationCard({
  child,
  projectId,
  autoStart,
  busy,
  onApprove,
  onReject,
  onStop,
}: {
  child: LeadDelegation;
  projectId: string;
  autoStart: boolean;
  busy: boolean;
  onApprove: () => void;
  onReject: () => void;
  onStop: () => void;
}) {
  const terminal = child.state === "ended" || child.state === "failed" || child.state === "rejected" || child.state === "cancelled";
  const link = safeResultUrl(child.resultSummary);
  const content = (
    <article className="min-w-0 rounded-md border bg-background p-2">
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <span className="min-w-0 flex-1 break-words text-xs font-medium">{child.title}</span>
        <span className="shrink-0 rounded-full bg-muted px-2 py-1 text-[10px] text-muted-foreground">{child.state}</span>
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        {!autoStart && child.state === "proposed" && <>
          <Button size="sm" className="min-h-10" disabled={busy} onClick={onApprove}>Approve</Button>
          <Button size="sm" className="min-h-10" disabled={busy} onClick={onReject}>Reject</Button>
        </>}
        {child.state === "running" && <Button size="sm" variant="danger" className="min-h-10" disabled={busy} onClick={onStop}>Stop</Button>}
        {child.childSessionId && <a className="inline-flex min-h-10 items-center rounded-md px-2 text-xs underline underline-offset-2" href={`#/projects/${encodeURIComponent(projectId)}/sessions/${encodeURIComponent(child.childSessionId)}`}>Open session</a>}
        {link && <a className="inline-flex min-h-10 items-center rounded-md px-2 text-xs underline underline-offset-2" href={link} target="_blank" rel="noreferrer">Open result link</a>}
      </div>
      {child.openRequests.length > 0 && <p role="status" className="mt-2 text-xs font-medium">Waiting for your answer: the child asks {requestKindText(child.openRequests[0]!.kind)}. Open the session to answer.</p>}
      {child.resultSummary && <p className="mt-2 line-clamp-2 break-words text-xs text-muted-foreground">{child.resultSummary}</p>}
      {(child.pullRequests ?? []).length > 0 && <div className="mt-2 text-xs text-muted-foreground"><PullRequestList pullRequests={child.pullRequests} /></div>}
    </article>
  );
  return terminal
    ? <details className="min-w-0"><summary className="min-h-10 cursor-pointer break-words py-2 text-xs">{child.title} · {child.state}</summary>{content}</details>
    : content;
}

export function LeadDelegations({ thread, projectId, autoStart, busyId, onAction }: {
  thread: LeadThread;
  projectId: string;
  autoStart: boolean;
  busyId: string | null;
  onAction: (id: string, action: "approve" | "reject" | "stop") => void;
}) {
  return (
    <section aria-label="Child sessions" className="shrink-0 border-b border-border bg-background px-2 py-2 sm:px-4">
      <div className="mx-auto flex max-w-[820px] min-w-0 flex-col gap-2">
        <h2 className="text-xs font-semibold">Children · {thread.children.length}</h2>
        {thread.children.length === 0 ? <p className="text-xs text-muted-foreground">No child sessions yet.</p> : (
          <ul className="flex min-w-0 flex-col gap-2">
            {thread.children.map((child) => <li key={child.id} className="min-w-0">
              <DelegationCard child={child} projectId={projectId} autoStart={autoStart} busy={busyId !== null}
                onApprove={() => onAction(child.id, "approve")} onReject={() => onAction(child.id, "reject")} onStop={() => onAction(child.id, "stop")} />
            </li>)}
          </ul>
        )}
      </div>
    </section>
  );
}

export function LeadReadOnlyTranscript({ items, speaker = "Lead" }: { items: LeadTranscriptItem[]; speaker?: string }) {
  if (items.length === 0) return <EmptyState>No transcript messages yet.</EmptyState>;
  return (
    <ol aria-label="Read-only transcript" className="flex min-w-0 flex-col gap-3">
      {items.map((item) => (
        <li key={item.id} className="min-w-0 rounded-md border bg-background p-3">
          <div className="flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
            <span className="font-medium">{item.kind === "assistant" ? speaker : item.kind === "user" ? "User" : item.toolName ?? "Tool"}</span>
            <time dateTime={String(item.seq)}>#{item.seq}</time>
          </div>
          {item.kind === "tool"
            ? <p className="mt-1 break-words text-sm">{item.summary ?? "Tool activity"}</p>
            : item.text && <p className="mt-1 whitespace-pre-wrap break-words text-sm">{item.text}</p>}
        </li>
      ))}
    </ol>
  );
}

function ReadOnlyDelegationCard({ api, child }: { api: OrchestraApi; child: LeadDelegation }) {
  const [items, setItems] = useState<LeadTranscriptItem[]>([]);
  const [cursor, setCursor] = useState<number | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(async (after?: number) => {
    setLoading(true);
    try {
      const page = await api.delegationTranscript(child.id, after);
      setItems((current) => after === undefined ? page.items : [...current, ...page.items.filter((item) => !current.some((saved) => saved.id === item.id))]);
      setCursor(page.nextAfter);
      setError(null);
    } catch (failure) {
      setError(describe(failure));
    } finally {
      setLoading(false);
    }
  }, [api, child.id]);
  const [loaded, setLoaded] = useState(false);
  const link = safeResultUrl(child.resultSummary);
  return (
    <details className="min-w-0" onToggle={(event) => {
      if (event.currentTarget.open && !loaded && !loading) { setLoaded(true); void load(); }
    }}>
      <summary className="min-h-10 cursor-pointer break-words py-2 text-xs">{child.title} · {child.state}</summary>
      <div className="flex min-w-0 flex-col gap-2 rounded-md border p-2">
        <h3 className="text-[11px] font-semibold">Child session transcript</h3>
        {child.resultSummary && <p className="break-words text-xs text-muted-foreground">{child.resultSummary}</p>}
        {link && <a className="inline-flex min-h-10 items-center text-xs underline underline-offset-2" href={link} target="_blank" rel="noreferrer">Open result link</a>}
        {error && <ErrorState>{error}</ErrorState>}
        {loading && <LoadingState label="Loading child transcript…" />}
        <LeadReadOnlyTranscript items={items} speaker="Child" />
        {loaded && <Button className="min-h-10 self-start" disabled={loading} onClick={() => void load(cursor ?? undefined)}>Refresh child transcript</Button>}
      </div>
    </details>
  );
}

export function LeadReadOnlyContent({ api, thread, items, loading, error }: {
  api: OrchestraApi;
  thread: LeadThread;
  items: LeadTranscriptItem[];
  loading: boolean;
  error: string | null;
}) {
  return (
    <div className="mx-auto flex w-full max-w-[820px] min-w-0 flex-col gap-4 p-3 sm:px-4">
      <p className="rounded-md border bg-muted/40 p-3 text-sm">Read-only: this lead uses {thread.ownerName}’s inference.</p>
      {waitingForAnswer(thread) && <p role="status" className="rounded-md border p-3 text-sm">Waiting for an answer from {thread.ownerName} in Sand.</p>}
      <section aria-label="Lead transcript" className="flex min-w-0 flex-col gap-2">
        <h2 className="text-xs font-semibold">Lead transcript</h2>
        {error && <ErrorState>{error}</ErrorState>}
        {loading && items.length === 0 && <LoadingState label="Loading transcript…" />}
        <LeadReadOnlyTranscript items={items} />
      </section>
      <section aria-label="Child sessions" className="flex min-w-0 flex-col gap-2">
        <h2 className="text-xs font-semibold">Children · {thread.children.length}</h2>
        {thread.children.length === 0 ? <p className="text-xs text-muted-foreground">No child sessions.</p> : (
          <ul className="flex min-w-0 flex-col gap-1 divide-y rounded-md border px-3">
            {thread.children.map((child) => <li key={child.id} className="min-w-0"><ReadOnlyDelegationCard api={api} child={child} /></li>)}
          </ul>
        )}
      </section>
    </div>
  );
}

interface ThreadData {
  project: Project;
  lead: Lead | null;
  thread: LeadThread;
  currentUserId: string;
}

export function LeadThreadPage({ api, projectId, threadId }: { api: OrchestraApi; projectId: string; threadId: string }) {
  const [data, setData] = useState<ThreadData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [sandReady, setSandReady] = useState<boolean | null>(null);
  const [access, setAccess] = useState<"checking" | "visible" | "missing">("checking");
  const [snapshot, setSnapshot] = useState<SessionSnapshot | null>(null);
  const [snapshotError, setSnapshotError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [readOnlyItems, setReadOnlyItems] = useState<LeadTranscriptItem[]>([]);
  const [readOnlyCursor, setReadOnlyCursor] = useState<number | null>(null);
  const [readOnlyLoading, setReadOnlyLoading] = useState(false);
  const [readOnlyError, setReadOnlyError] = useState<string | null>(null);

  const reload = useCallback(async () => {
    setLoading(true);
    try {
      const [project, thread, me] = await Promise.all([api.project(projectId), api.leadThread(threadId), api.me()]);
      const lead = thread.ownerUserId === me.id ? await api.lead(projectId) : null;
      setData({ project, thread, lead, currentUserId: me.id });
      setError(null);
    } catch (failure) {
      setError(describe(failure));
    } finally {
      setLoading(false);
    }
  }, [api, projectId, threadId]);

  useEffect(() => { void reload(); }, [reload]);
  const mine = data !== null && data.thread.ownerUserId === data.currentUserId;
  const threadStarting = data?.thread.state === "starting";
  useEffect(() => {
    if (!threadStarting) return;
    const timer = setInterval(() => void reload(), 3000);
    return () => clearInterval(timer);
  }, [reload, threadStarting]);
  const sessionId = data?.thread.sessionId ?? null;

  const loadSnapshot = useCallback(async () => {
    setSnapshotError(null);
    if (!mine || !sessionId) return;
    try {
      const sessions = await api.projectSessions(projectId);
      if (!sessions.some((session) => session.id === sessionId)) {
        setAccess("missing");
        setSnapshot(null);
        return;
      }
      setAccess("visible");
      const next = await api.sandSession(sessionId);
      setSnapshot(next ?? null);
      setSnapshotError(next ? null : "Sand did not return this lead session.");
    } catch (failure) {
      setSnapshotError(describe(failure));
    }
  }, [api, mine, projectId, sessionId]);
  const resync = useCallback(() => { void loadSnapshot(); }, [loadSnapshot]);

  useEffect(() => {
    let live = true;
    if (!data || !mine || !sessionId) return;
    void api.sandAvailable().then(async (ready) => {
      if (!live) return;
      setSandReady(ready);
      if (ready) await loadSnapshot();
    }, (failure) => {
      if (live) { setSandReady(false); setSnapshotError(describe(failure)); }
    });
    return () => { live = false; };
  }, [api, data, loadSnapshot, mine, sessionId]);

  const loadReadOnlyTranscript = useCallback(async (after?: number) => {
    setReadOnlyLoading(true);
    try {
      const page = await api.leadTranscript(threadId, after);
      setReadOnlyItems((current) => after === undefined ? page.items : [...current, ...page.items.filter((item) => !current.some((saved) => saved.id === item.id))]);
      setReadOnlyCursor(page.nextAfter);
      setReadOnlyError(null);
    } catch (failure) {
      setReadOnlyError(describe(failure));
    } finally {
      setReadOnlyLoading(false);
    }
  }, [api, threadId]);

  useEffect(() => {
    if (!data || mine) return;
    void loadReadOnlyTranscript();
  }, [data?.thread.id, loadReadOnlyTranscript, mine]);
  const readOnlyActive = data !== null && !mine && data.thread.state === "open";
  useEffect(() => {
    if (!readOnlyActive) return;
    const timer = setInterval(() => void loadReadOnlyTranscript(readOnlyCursor ?? undefined), 5000);
    return () => clearInterval(timer);
  }, [loadReadOnlyTranscript, readOnlyActive, readOnlyCursor]);
  const refreshReadOnlyTranscript = useCallback(() => {
    void loadReadOnlyTranscript(readOnlyCursor ?? undefined);
  }, [loadReadOnlyTranscript, readOnlyCursor]);

  const runChildAction = async (id: string, action: "approve" | "reject" | "stop") => {
    if (!mine || busyId) return;
    setBusyId(id);
    try {
      if (action === "approve") await api.approveLeadDelegation(id);
      else if (action === "reject") await api.rejectLeadDelegation(id);
      else await api.stopLeadDelegation(id);
      await reload();
      setActionError(null);
    } catch (failure) {
      setActionError(describe(failure));
    } finally {
      setBusyId(null);
    }
  };

  const stopThread = async () => {
    if (!mine || !data || busyId) return;
    setBusyId("thread");
    try {
      await api.archiveLeadThread(data.thread.id);
      await reload();
      setActionError(null);
    } catch (failure) {
      setActionError(describe(failure));
    } finally {
      setBusyId(null);
    }
  };

  const back = <a href={`#/projects/${encodeURIComponent(projectId)}/chats`} aria-label="Back to chats" className="flex size-10 items-center justify-center rounded-md hover:bg-accent"><ArrowLeft className="size-5" /></a>;
  if (loading && !data) return <div className="flex h-full min-h-0 flex-col"><PageHeader title="Lead thread" back={back} /><LoadingState label="Loading lead thread…" className="m-4" /></div>;
  if (error || !data) return <div className="flex h-full min-h-0 flex-col"><PageHeader title="Lead thread" back={back} /><ErrorState className="m-4">{error ?? "Lead thread not found."}</ErrorState></div>;

  const { project, lead, thread } = data;
  const status = threadStatus(thread, mine ? snapshot?.session : undefined);
  const statusLabel = status === "needs you" ? (waitingForAnswer(thread) ? (mine ? "Waiting for your answer" : "Waiting for an answer") : "Needs you") : status === "ended" ? "Ended" : status === "failed" ? "Failed" : "Running";
  const pageHeader = (
    <PageHeader title={thread.title} sub={`${project.name} · Lead · ${statusLabel}`} back={back}
      actions={mine
        ? thread.state !== "archived" && <Button variant="danger" className="min-h-10" disabled={busyId !== null} onClick={() => void stopThread()}>Stop thread</Button>
        : <Button variant="outline" className="min-h-10" disabled={readOnlyLoading} onClick={refreshReadOnlyTranscript}>Refresh transcript</Button>} />
  );
  if (!mine) return (
    <div className="flex h-full min-h-0 min-w-0 flex-col overflow-hidden">
      {pageHeader}
      <div className="scrollbar-thin min-h-0 flex-1 overflow-y-auto overscroll-contain">
        <LeadReadOnlyContent api={api} thread={thread} items={readOnlyItems} loading={readOnlyLoading} error={readOnlyError} />
      </div>
    </div>
  );
  if (thread.state === "starting" || !thread.sessionId) return <div className="flex h-full min-h-0 flex-col">{pageHeader}<LoadingState label="Starting lead session…" className="m-4" /></div>;
  if (sandReady === false) return (
    <div className="flex h-full min-h-0 flex-col">{pageHeader}
      <div className="m-4 flex flex-wrap items-center gap-2 text-sm">
        <span>Sign in to Sand with your own account to watch and prompt the lead session.</span>
        {snapshotError && <ErrorState>{snapshotError}</ErrorState>}
        <Button className="min-h-10" onClick={() => void api.connectSand().then(() => { setSandReady(true); void loadSnapshot(); }).catch((failure) => setSnapshotError(describe(failure)))}>Sign in to Sand</Button>
      </div>
    </div>
  );
  if (access === "missing") return <div className="flex h-full min-h-0 flex-col">{pageHeader}<ErrorState className="m-4">This lead session is not visible in your Sand sessions for this project. Check the service-created session's person visibility and your Sand grant.</ErrorState></div>;
  if (snapshotError) return <div className="flex h-full min-h-0 flex-col">{pageHeader}<ErrorState className="m-4">{snapshotError}</ErrorState></div>;
  if (!snapshot) return <div className="flex h-full min-h-0 flex-col">{pageHeader}<LoadingState label="Loading lead session…" className="m-4" /></div>;

  return (
    <div className="flex h-full min-h-0 min-w-0 flex-col overflow-hidden">
      {pageHeader}
      {actionError && <ErrorState className="mx-3 my-1 shrink-0">{actionError}</ErrorState>}
      {thread.openRequests.length > 0 && <p role="status" className="mx-3 my-1 shrink-0 rounded-md border border-amber-500/40 bg-amber-500/10 p-2 text-xs">Waiting for your answer: the lead asks {requestKindText(thread.openRequests[0]!.kind)}. Answer it in the conversation below.</p>}
      <LeadChat api={api} snapshot={snapshot} onResync={resync}
        beforeTranscript={<LeadDelegations thread={thread} projectId={project.id} autoStart={lead?.autoStart ?? true} busyId={busyId} onAction={(id, action) => void runChildAction(id, action)} />} />
    </div>
  );
}

function LeadChat({ api, snapshot, onResync, beforeTranscript }: {
  api: OrchestraApi;
  snapshot: SessionSnapshot;
  onResync: () => void;
  beforeTranscript: ReactNode;
}) {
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
  const [models, setModels] = useState<ModelChoice[]>([]);
  const [modelError, setModelError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    void Promise.resolve().then(() => api.sandModels(store.session.harness)).then((result) => { if (live) { setModels(result.models); setModelError(null); } }, (failure) => {
      if (live) setModelError(describe(failure));
    });
    return () => { live = false; };
  }, [api, store.session.harness]);

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
      {modelError && <ErrorState className="shrink-0 px-3 py-1">{modelError}</ErrorState>}
      <SessionConversation store={store} api={chatApi} models={models} beforeTranscript={beforeTranscript} />
    </div>
  );
}
