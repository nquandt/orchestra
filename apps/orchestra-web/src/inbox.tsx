// The Inbox page (`#/inbox`): a tool page (docs/architecture.md, "Layout") of two full-height panes, a list (Needs you,
// Updates, All; one entry per subject) and a preview of the selected entry with its context, history and actions. Its
// own chunk (React.lazy).
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import type { NeedsYouCard, Project, WorkItem } from "@orchestra/orchestra-contract";
import type { AgentRequest, RequestDecision, SessionSnapshot } from "@orchestra/client-core/types.ts";
import { ArrowLeft } from "lucide-react";
import { EmptyState } from "@orchestra/ui-session/components/app-state.tsx";
import { RequestCard } from "@orchestra/ui-session/components/requests.tsx";
import { Button } from "@orchestra/ui-session/components/ui/button.tsx";
import { Menu, MenuItem } from "@orchestra/ui-session/components/ui/menu.tsx";
import { cn, relTime } from "@orchestra/ui-session/lib/utils.ts";
import { describe, type OrchestraApi } from "./api.ts";
import { go, routeHash } from "./route.ts";
import {
  acceptsOwnWords,
  defaultSnooze,
  entriesOfTab,
  entryRoute,
  entryWhere,
  INBOX_TABS,
  inboxEntries,
  keepSelection,
  moveSelection,
  selectionAfterRemoval,
  snoozeChoices,
  type InboxEntry,
  type InboxEvent,
  type InboxTab,
} from "./inbox-model.ts";
import { dismissInboxEntry, snoozeInboxEntry, useInboxMarks } from "./inbox-marks.ts";
import { keys } from "./query-keys.ts";
import { DelayedPending, Problem } from "./pending.tsx";
import { PullRequestList } from "./submission.tsx";
import {
  needsYouQuery,
  sandStatusQuery,
  sessionSnapshotQuery,
  threadsQuery,
  updatesQuery,
  useDispatchAction,
  useNeedsYouItemStates,
  useSubmitHeld,
  useWorkAction,
  workBoardQuery,
  type WorkAction,
} from "./queries.ts";
import { shouldHandleShortcutInTarget } from "./shortcut-registry.ts";
import { usePreferences } from "./use-preferences.ts";

/** The colors of a kind mark, by tone (the shared tokens). */
const MARK_TONE: Record<string, string> = {
  warn: "bg-warn-bg text-warn",
  info: "bg-info-bg text-info",
  danger: "bg-danger-bg text-danger",
  ok: "bg-muted text-ok",
  violet: "bg-violet-bg text-violet",
  neutral: "bg-muted text-muted-foreground",
  outline: "border border-border text-muted-foreground",
};
const KIND_TONE: Record<string, string> = {
  warn: "text-warn", info: "text-info", danger: "text-danger", ok: "text-ok", violet: "text-violet", neutral: "text-muted-foreground", outline: "text-muted-foreground",
};

/**
 * The Inbox. Needs you: the cards of `GET /v1/needs-you` that the person has not marked done or snoozed and whose item
 * is open (the sidebar count reads the same cards and marks). Updates: `GET /v1/updates`. Keys: j/k move, Enter opens,
 * E marks done, H snoozes until tomorrow at 08:00.
 */
export function InboxPage({ api, projects, projectsError, personId }: { api: OrchestraApi; projects: Project[] | null; projectsError: string | null; personId: string }) {
  const needsYou = useQuery(needsYouQuery(api));
  const updates = useQuery(updatesQuery(api));
  const cards = needsYou.data;
  const itemStates = useNeedsYouItemStates(api, cards);
  const marks = useInboxMarks(personId);
  const [tab, setTab] = useState<InboxTab>("needs");
  const [selected, setSelected] = useState<string | null>(null);
  // On a narrow screen one pane shows at a time: the preview after a pick.
  const [showPreview, setShowPreview] = useState(false);
  const root = useRef<HTMLDivElement>(null);

  // The person's notify kinds (My preferences): which cards show in Needs you; failed runs too when set.
  const notify = usePreferences(api).preferences.inboxNotify;
  const groups = useMemo(() => inboxEntries({ cards: cards ?? [], updates: updates.data ?? null, itemStates, hidden: marks.hidden, notify }),
    [cards, updates.data, itemStates, marks.hidden, notify]);
  const entries = entriesOfTab(groups, tab);
  const current = keepSelection(entries, selected);
  const entry = entries.find((candidate) => candidate.key === current) ?? null;

  // The thread titles of the entries' threads, from the thread lists of their projects (the sidebar reads them too).
  const threadProjects = [...new Set(entries.filter((candidate) => candidate.threadId).map((candidate) => candidate.projectId))];
  const threadLists = useQueries({ queries: threadProjects.map((projectId) => threadsQuery(api, projectId)) });
  const threadTitles = new Map<string, string>();
  for (const list of threadLists) for (const thread of list.data ?? []) threadTitles.set(thread.id, thread.title);
  const projectName = (projectId: string) => projects?.find((project) => project.id === projectId)?.name ?? "Project";

  const checking = cards?.some((card) => {
    const state = itemStates.get(`${card.projectId}:${card.itemId}`);
    return state === undefined || state === "checking";
  }) ?? false;
  const loading = (tab !== "updates" && cards === undefined && !needsYou.isError) || (tab !== "needs" && updates.data === undefined && !updates.isError);
  const error = [needsYou.error && !cards ? describe(needsYou.error) : null, updates.error && updates.data === undefined ? describe(updates.error) : null]
    .filter(Boolean).join(" ") || null;

  const keyState = useRef({ entries, current, entry });
  keyState.current = { entries, current, entry };
  // Reads the entries of the last render (the key handler is made once).
  const remove = (key: string, mark: () => void) => {
    const next = selectionAfterRemoval(keyState.current.entries, key);
    mark();
    setSelected(next);
    if (next === null) setShowPreview(false);
  };
  // Done and Snooze write the entry's mark keys: a card, or a whole subject at its newest event.
  const markDone = (target: InboxEntry) => remove(target.key, () => dismissInboxEntry(personId, target.markKeys));
  const snooze = (target: InboxEntry, until: number) => remove(target.key, () => snoozeInboxEntry(personId, target.markKeys, until));

  // The keys of the page. A key that the app took (preventDefault) or a key in a text field is not the page's.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return;
      const target = event.target instanceof Element ? event.target : null;
      // Keys in the sidebar or another part of the shell stay theirs.
      if (target && target !== document.body && !root.current?.contains(target)) return;
      const isRow = target?.closest("[data-inbox-row]") !== null && target !== null;
      if (!isRow && !shouldHandleShortcutInTarget(event, event.target)) return;
      const state = keyState.current;
      const key = event.key.toLowerCase();
      if (key === "j" || key === "arrowdown" || key === "k" || key === "arrowup") {
        event.preventDefault();
        const next = moveSelection(state.entries, state.current, key === "j" || key === "arrowdown" ? 1 : -1);
        setSelected(next);
        if (next) root.current?.querySelector<HTMLElement>(`[data-inbox-row="${CSS.escape(next)}"]`)?.focus();
      } else if (key === "enter" && state.entry && !event.shiftKey) {
        event.preventDefault();
        go(entryRoute(state.entry));
      } else if (key === "e" && state.entry && !event.shiftKey) {
        event.preventDefault();
        markDone(state.entry);
      } else if (key === "h" && state.entry && !event.shiftKey) {
        event.preventDefault();
        snooze(state.entry, defaultSnooze(new Date()));
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
    // The handler reads the current entries from keyState; markDone and snooze read the person only.
  }, [personId]);

  const list = (
    // The list pane: TOOL_LIST_WIDTH (400 px) next to the sidebar, with its own scroll.
    <section aria-label="Inbox items" className={cn("flex min-h-0 w-full flex-col border-border md:w-[25rem] md:max-w-[45%] md:shrink-0 md:border-r", showPreview && "hidden md:flex")}>
      <header className="flex h-12 shrink-0 items-center gap-2 border-b border-border px-4">
        <h1 className="type-page-title mr-2">Inbox</h1>
        <div role="tablist" aria-label="Inbox tabs" className="flex items-center gap-1">
          {INBOX_TABS.map((candidate) => {
            const count = candidate.id === "needs" ? groups.needs.length : null;
            return <button key={candidate.id} type="button" role="tab" aria-selected={tab === candidate.id}
              className={cn("rounded-md px-2.5 py-0.5 text-xs", tab === candidate.id ? "bg-accent text-foreground" : "text-muted-foreground hover:text-foreground")}
              onClick={() => { setTab(candidate.id); setSelected(null); }}>
              {candidate.label}{count ? ` · ${count}` : ""}
            </button>;
          })}
        </div>
      </header>
      <div className="scrollbar-thin min-h-0 flex-1 overflow-y-auto p-1">
        <Problem message={projectsError} />
        <Problem message={error} />
        {loading && <DelayedPending label="Loading the Inbox…" className="m-2" />}
        {!loading && entries.length === 0 && (tab === "needs" && checking
          ? <DelayedPending label="Checking item status…" className="m-2" />
          : <InboxEmpty tab={tab} updatesKnown={updates.data !== null} onShowNeeds={() => setTab("needs")} />)}
        {entries.map((candidate) => (
          <InboxRow key={candidate.key} entry={candidate} selected={candidate.key === current}
            where={entryWhere(candidate, projectName(candidate.projectId), candidate.threadId ? threadTitles.get(candidate.threadId) : undefined)}
            onPick={() => { setSelected(candidate.key); setShowPreview(true); }} />
        ))}
      </div>
    </section>
  );

  return (
    // A tool page: the two panes fill the main area, at any screen width.
    <div ref={root} className="flex h-full min-h-0 w-full overflow-hidden">
      {list}
      <section aria-label="Preview" className={cn("min-w-0 flex-1 flex-col", showPreview ? "flex" : "hidden md:flex")}>
        {entry
          ? <InboxPreview key={entry.key} api={api} entry={entry}
            where={entryWhere(entry, projectName(entry.projectId), entry.threadId ? threadTitles.get(entry.threadId) : undefined)}
            threadTitle={entry.threadId ? threadTitles.get(entry.threadId) : undefined}
            onBack={() => setShowPreview(false)} onDone={() => markDone(entry)} onSnooze={(until) => snooze(entry, until)} />
          : <div className="hidden h-full items-center justify-center text-sm text-muted-foreground md:flex">Pick an entry to see it here.</div>}
      </section>
    </div>
  );
}

function InboxEmpty({ tab, updatesKnown, onShowNeeds }: { tab: InboxTab; updatesKnown: boolean; onShowNeeds: () => void }) {
  if (tab === "updates" && !updatesKnown) return <EmptyState className="m-2">This Orchestra service does not list updates yet.</EmptyState>;
  if (tab === "updates") return (
    <div className="m-2 flex flex-col items-start gap-2 text-sm text-muted-foreground">
      <p>No updates in the last 14 days.</p>
      <Button size="sm" variant="outline" onClick={onShowNeeds}>Show Needs you</Button>
    </div>
  );
  return (
    <div className="m-2 flex flex-col items-start gap-2 text-sm text-muted-foreground">
      <p>{tab === "all" ? "Nothing in the Inbox right now." : "Nothing needs you right now."}</p>
      <Button size="sm" variant="outline" onClick={() => go({ page: "new-thread" })}>New thread</Button>
    </div>
  );
}

function InboxRow({ entry, selected, where, onPick }: { entry: InboxEntry; selected: boolean; where: string; onPick: () => void }) {
  return (
    // The selected row: a background and a 2 px accent on the left. Keyboard focus: the shared :focus-visible rule.
    <button type="button" data-inbox-row={entry.key} aria-current={selected ? "true" : undefined} onClick={onPick}
      className={cn("flex w-full gap-2.5 rounded-md p-2.5 text-left", selected ? "bg-accent shadow-[inset_2px_0_0_var(--color-primary)]" : "hover:bg-accent/60")}>
      <KindMark entry={entry} />
      <span className="flex min-w-0 flex-1 flex-col gap-px">
        <span className="flex min-w-0 gap-1.5 text-xs text-muted-foreground">
          <span className="shrink-0">{entry.kind}</span><span aria-hidden>·</span><span className="truncate">{where}</span>
          <span className="flex-1" />
          {entry.earlier > 0 && <span className="shrink-0 rounded-full bg-muted px-1.5 text-[11px] leading-4 tabular-nums" title={earlierText(entry.earlier)}>
            <span aria-hidden>+{entry.earlier}</span><span className="sr-only">{earlierText(entry.earlier)}</span>
          </span>}
          <span className="shrink-0">{relTime(entry.at)}</span>
        </span>
        <span className={cn("truncate text-sm", entry.group === "needs" ? "font-semibold" : "font-normal")}>{entry.title}</span>
        <span className="truncate text-[13px] text-muted-foreground">{entry.line}</span>
      </span>
    </button>
  );
}

function earlierText(count: number): string {
  return count === 1 ? "1 earlier event" : `${count} earlier events`;
}

function KindMark({ entry }: { entry: InboxEntry }) {
  return <span aria-hidden className={cn("flex size-[26px] shrink-0 items-center justify-center rounded-[7px] text-[11px] font-semibold", MARK_TONE[entry.tone])}>{entry.mark}</span>;
}

function InboxPreview({ api, entry, where, threadTitle, onBack, onDone, onSnooze }: {
  api: OrchestraApi;
  entry: InboxEntry;
  where: string;
  threadTitle: string | undefined;
  onBack: () => void;
  onDone: () => void;
  onSnooze: (until: number) => void;
}) {
  const board = useQuery(workBoardQuery(api, entry.projectId));
  const item = board.data?.find((candidate) => candidate.id === entry.itemId) ?? null;
  const open = routeHash(entryRoute(entry));
  const context: { label: string; value: ReactNode }[] = [];
  if (entry.threadId) context.push({ label: "Thread", value: <a className="underline-offset-2 hover:underline" href={routeHash({ page: "thread", projectId: entry.projectId, threadId: entry.threadId })}>{threadTitle ?? entry.title}</a> });
  if (entry.itemId) context.push({ label: "Work item", value: <a className="underline-offset-2 hover:underline" href={routeHash({ page: "item", projectId: entry.projectId, itemId: entry.itemId })}>{item ? `${item.title} · ${stateText(item.state)}` : "Open the work item"}</a> });
  if (entry.pullRequests.length > 0) context.push({ label: entry.pullRequests.length > 1 ? "Pull requests" : "Pull request", value: <PullRequestList pullRequests={entry.pullRequests} /> });
  const sessionId = entry.group === "needs" ? ("sessionId" in entry.card ? entry.card.sessionId : null) : entry.update.sessionId;
  const sandLink = sessionId ? api.sandLink(sessionId) : null;
  if (sandLink) context.push({ label: "Session", value: <a className="underline underline-offset-2" href={sandLink} target="_blank" rel="noreferrer">Open in Sand</a> });

  return (
    <>
      <header className="flex h-12 shrink-0 items-center gap-2 border-b border-border px-4 text-[13px]">
        <button type="button" className="-ml-2 flex size-8 items-center justify-center rounded-md hover:bg-accent md:hidden" aria-label="Back to the list" onClick={onBack}><ArrowLeft className="size-4" /></button>
        {/* The subject: its kind and title, the project (and thread) as meta. */}
        <span className={cn("shrink-0 text-xs font-medium", KIND_TONE[entry.tone])}>{entry.kind}</span>
        <h2 className="min-w-0 truncate text-sm font-semibold">{entry.title}</h2>
        <span className="hidden min-w-0 shrink truncate text-muted-foreground sm:inline">· {where}</span>
        <span className="flex-1" />
        <Menu align="end" trigger={({ toggle, open: menuOpen }) => (
          <Button size="sm" variant="outline" aria-expanded={menuOpen} onClick={toggle}>Snooze <kbd className="ml-1.5 text-muted-foreground">H</kbd></Button>
        )}>
          {(close) => snoozeChoices(new Date()).map((choice) => (
            <MenuItem key={choice.id} hint={choice.id === "tomorrow" ? "H" : undefined} onClick={() => { close(); onSnooze(choice.until); }}>{choice.label}</MenuItem>
          ))}
        </Menu>
        <Button size="sm" variant="outline" onClick={onDone}>Done <kbd className="ml-1.5 text-muted-foreground">E</kbd></Button>
      </header>
      <div className="scrollbar-thin min-h-0 flex-1 overflow-y-auto">
        {/* A left-aligned reading column. */}
        <div className="flex max-w-reading flex-col gap-4 px-6 py-6">
          <p className="text-sm">{entry.line}</p>
          <div className="flex flex-col gap-1.5 rounded-lg border border-border bg-card px-3.5 py-3 text-[13px]">
            <div className="text-xs text-muted-foreground">Context</div>
            {context.map((row) => (
              <div key={row.label} className="flex gap-2"><span className="w-24 shrink-0 text-muted-foreground">{row.label}</span><span className="min-w-0">{row.value}</span></div>
            ))}
          </div>
          <EntryActions api={api} entry={entry} item={item} openHref={open} />
          {entry.earlier > 0 && <EntryHistory entry={entry} />}
        </div>
      </div>
    </>
  );
}

/** The history of the entry's subject, newest first: each event's kind and line (the pull requests are in the context). */
function EntryHistory({ entry }: { entry: InboxEntry }) {
  return (
    <section aria-label="History" className="flex flex-col gap-1.5 text-[13px]">
      <h3 className="text-xs text-muted-foreground">History</h3>
      <ol className="flex flex-col">
        {entry.history.map((event) => <HistoryRow key={event.key} event={event} title={event.title !== entry.title ? event.title : null} />)}
      </ol>
    </section>
  );
}

function HistoryRow({ event, title }: { event: InboxEvent; title: string | null }) {
  return (
    <li className="flex gap-2 border-b border-border py-1.5 last:border-b-0">
      <span className="min-w-0 flex-1">
        <span className={cn("font-medium", KIND_TONE[event.tone])}>{event.kind}</span>
        {title && <span> · {title}</span>}
        {event.line && <span className="text-muted-foreground"> · {event.line}</span>}
      </span>
      <time className="shrink-0 text-xs text-muted-foreground" dateTime={new Date(event.at).toISOString()}>{relTime(event.at)}</time>
    </li>
  );
}

function stateText(state: WorkItem["state"]): string {
  return state === "in_work" ? "in work" : state === "in_review" ? "in review" : state;
}

/** The actions of an entry: those that its kind of card has elsewhere in the app, then "Open". */
function EntryActions({ api, entry, item, openHref }: { api: OrchestraApi; entry: InboxEntry; item: WorkItem | null; openHref: string }) {
  const work = useWorkAction(api, entry.projectId);
  const dispatch = useDispatchAction(api, entry.projectId);
  const submitHeld = useSubmitHeld(api);
  const [error, setError] = useState<string | null>(null);
  const busy = work.isPending || dispatch.isPending || submitHeld.isPending;
  const run = (action: () => Promise<unknown>) => {
    setError(null);
    void action().catch((failure) => setError(describe(failure)));
  };
  const workAction = (action: WorkAction) => item ? () => run(() => work.mutateAsync({ action, item })) : undefined;
  const openLabel = entry.threadId ? "Open the thread" : "Open the work item";
  const card: NeedsYouCard | null = entry.group === "needs" ? entry.card : null;

  const actions: { label: string; onClick: (() => void) | undefined }[] = [];
  if (card?.kind === "dispatch_held") {
    if (card.canSubmitForReview) actions.push({ label: "Submit for review", onClick: () => run(() => submitHeld.mutateAsync(card)) });
    actions.push({ label: "Resume session", onClick: () => run(() => dispatch.mutateAsync({ action: "resume", itemId: card.itemId })) });
  } else if (card?.kind === "sand_grant") {
    actions.push({ label: "Resume session", onClick: () => run(() => dispatch.mutateAsync({ action: "resume", itemId: card.itemId })) });
  } else if (item?.state === "in_review" && (card?.kind === "timed_out" || (entry.group === "update" && entry.update.kind === "run_done"))) {
    actions.push({ label: "Done", onClick: workAction("complete") }, { label: "Return", onClick: workAction("return") });
  } else if (card?.kind === "timed_out" && card.reason === "pickup" && item?.state === "ready" && api.dispatchEnabled) {
    actions.push({ label: "Start session", onClick: () => run(() => dispatch.mutateAsync({ action: "start", itemId: card.itemId })) });
  } else if (card?.kind === "return_limit" && item?.state === "proposed") {
    actions.push({ label: "Promote", onClick: workAction("promote") });
  }

  return (
    <>
      {(card?.kind === "lead_question" || card?.kind === "dispatch_question") && <QuestionAnswer api={api} card={card} />}
      <div className="flex flex-wrap items-center gap-2">
        {actions.map((action, index) => (
          <Button key={action.label} variant={index === 0 ? "default" : "outline"} disabled={busy || !action.onClick} onClick={action.onClick}>{action.label}</Button>
        ))}
        <a href={openHref} className="flex h-9 items-center px-1.5 text-[13px] text-info underline-offset-2 hover:underline">{openLabel} →</a>
      </div>
      <Problem message={error} />
    </>
  );
}

/**
 * The answer to an agent's question or approval: the open request of the session, read from Sand with the person's own
 * sign-in, answered with the request card of the thread view. Orchestra itself knows only the kind of the request.
 */
function QuestionAnswer({ api, card }: { api: OrchestraApi; card: Extract<NeedsYouCard, { kind: "lead_question" | "dispatch_question" }> }) {
  const qc = useQueryClient();
  const sandReady = useQuery(sandStatusQuery(api)).data;
  // Read again on each visit: the cached snapshot can be older than the request.
  const snapshot = useQuery({ ...sessionSnapshotQuery(api, card.sessionId), enabled: sandReady === true, staleTime: 0, refetchOnMount: "always" });
  const [error, setError] = useState<string | null>(null);
  const [answered, setAnswered] = useState(false);
  const [words, setWords] = useState("");
  const [sending, setSending] = useState(false);
  const sandLink = api.sandLink(card.sessionId);
  const request: AgentRequest | undefined = snapshot.data?.requests[0];

  const answer = async (target: AgentRequest, decision: RequestDecision) => {
    setError(null);
    setSending(true);
    try {
      await api.sandAnswerRequest(card.sessionId, target.id, decision);
      qc.setQueryData<SessionSnapshot | null>(keys.session(card.sessionId), (current) => current ? { ...current, requests: current.requests.filter((open) => open.id !== target.id) } : current);
      setAnswered(true);
      setWords("");
      // The card goes when Orchestra hears the answer from Sand.
      void qc.invalidateQueries({ queryKey: keys.needsYou() });
    } catch (failure) {
      setError(describe(failure));
    } finally {
      setSending(false);
    }
  };

  const inSand = sandLink
    ? <a className="underline underline-offset-2" href={sandLink} target="_blank" rel="noreferrer">Answer in Sand</a>
    : <span>Answer it in Sand.</span>;
  if (sandReady === false) return (
    <div className="flex flex-wrap items-center gap-2 text-sm">
      <span className="text-muted-foreground">Sign in to Sand to read and answer the request here.</span>
      <Button size="sm" variant="outline" onClick={() => void api.connectSand().then(() => qc.invalidateQueries({ queryKey: keys.sandStatus() })).catch((failure) => setError(describe(failure)))}>Sign in to Sand</Button>
      <span className="text-xs">{inSand}</span>
      <Problem message={error} />
    </div>
  );
  if (sandReady === undefined || (snapshot.data === undefined && !snapshot.isError)) return <DelayedPending label="Reading the request…" />;
  if (snapshot.isError && snapshot.data === undefined) return <div className="flex flex-col gap-1 text-sm"><Problem message={describe(snapshot.error)} /><span className="text-xs">{inSand}</span></div>;
  if (!request) return (
    <p role="status" className="text-sm text-muted-foreground">
      {answered ? "Answered. The entry goes when Orchestra hears the answer from Sand." : <>The request shows here when the session delivers it. {inSand}</>}
    </p>
  );
  const ownWords = acceptsOwnWords(request);
  return (
    <div className="flex flex-col gap-3">
      <RequestCard req={request} onAnswer={(decision) => void answer(request, decision)} />
      {ownWords && <form className="flex flex-col gap-2" onSubmit={(event) => {
        event.preventDefault();
        const text = words.trim();
        if (text) void answer(request, { type: "answer", values: [[text]] });
      }}>
        <label htmlFor="inbox-own-words" className="text-xs text-muted-foreground">Or answer in your own words</label>
        <textarea id="inbox-own-words" rows={2} value={words} onChange={(event) => setWords(event.target.value)}
          placeholder={card.kind === "lead_question" && !card.delegationId ? "The lead gets this as your answer" : "The agent gets this as your answer"}
          onKeyDown={(event) => { if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) event.currentTarget.form?.requestSubmit(); }}
          className="resize-none rounded-lg border border-input bg-card px-3 py-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" />
        <Button type="submit" size="sm" className="w-fit" disabled={sending || !words.trim()}>Send the answer</Button>
      </form>}
      <Problem message={error} />
    </div>
  );
}

