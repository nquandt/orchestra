// The work board of a project: its own chunk (React.lazy in pages.tsx), loaded on the first open or a hover.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { allows, type Project, type WorkItem } from "@orchestra/orchestra-contract";

import { Badge } from "@orchestra/ui-session/components/ui/badge.tsx";
import { Button } from "@orchestra/ui-session/components/ui/button.tsx";

import { describe, type OrchestraApi } from "./api.ts";
import { go, replaceRoute, routeHash } from "./route.ts";
import { WORK_STATE_LABELS, workCardPullRequests } from "./project-tabs.tsx";

import { pullRequestHref, pullRequestText } from "./submission.tsx";
import { workBoardColumns, workCardRepository, workCardSessionChip, workItemsForColumn, type WorkCardSessionTone } from "./work-board-model.ts";
import { dropLegacyWorkBoardPreferences, legacyValuesToMove, readLegacyWorkBoardPreferences } from "./work-board-preferences.ts";
import { usePreferences } from "./use-preferences.ts";
import { isClosed, simpleIssueGroups, trackingModeOf, workLayout, workListGroups, type WorkGroup } from "./work-view-model.ts";
import type { WorkItemShortcut } from "./shortcut-registry.ts";
import { DelayedPending, Problem } from "./pending.tsx";
import { settleWork } from "./queries.ts";
import { needsYouQuery, prefetchWorkItem, submissionsQuery, useCreateThread, useDispatchAction, useWorkAction, workBoardQuery, workItemQuery } from "./queries.ts";
import { copyWorkItemLink, ItemPage, type CurrentWorkItemChange } from "./item-page.tsx";
import { canStartWorkThread, workThreadInput } from "./thread-kind.ts";
import { SidePanel, useSidePanelMode } from "./layout.tsx";
import { boardFlyoutInset } from "./layout-model.ts";

export function latestDispatchForItem<T extends { itemId: string }>(dispatches: readonly T[] | null | undefined, itemId: string): T | undefined {
  if (!dispatches) return undefined;
  for (let index = dispatches.length - 1; index >= 0; index--) {
    const dispatch = dispatches[index];
    if (dispatch?.itemId === itemId) return dispatch;
  }
  return undefined;
}

const SESSION_CHIP_DOT: Record<WorkCardSessionTone, string> = { info: "bg-info", warn: "bg-warn", danger: "bg-danger" };

export function WorkBoard({ api, project, personId, flyoutItemId = null, onNewWorkItem, onFocusedWorkItemChange }: {
  api: OrchestraApi;
  project: Project;
  personId: string;
  /** The item of the flyout (the `item` of the route `#/projects/{id}/work?item={item}`), else null. */
  flyoutItemId?: string | null;
  /** Open the New work item dialog of the shell, with a status (a column's +) or none. */
  onNewWorkItem?: (status: "proposed" | "ready" | null) => void;
  onFocusedWorkItemChange: CurrentWorkItemChange;
}) {
  const queryClient = useQueryClient();
  // The board, its sessions and Needs you: the cache shows them at once on a second visit and reads them again in
  // the background (every 30 seconds, on focus, and after each change).
  const itemsResult = useQuery(workBoardQuery(api, project.id));
  const dispatchesResult = useQuery(submissionsQuery(api, project.id));
  const needsYouResult = useQuery(needsYouQuery(api));
  const items = itemsResult.data;
  const dispatches = dispatchesResult.data;
  const needsYou = needsYouResult.data;
  const itemsError = itemsResult.error && !items ? describe(itemsResult.error) : null;
  const dispatchesError = dispatchesResult.error && !dispatches ? describe(dispatchesResult.error) : null;
  const needsYouError = needsYouResult.error && !needsYou ? describe(needsYouResult.error) : null;
  const workAction = useWorkAction(api, project.id);
  const dispatchAction = useDispatchAction(api, project.id);
  const createThread = useCreateThread(api);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [focusedId, setFocusedId] = useState<string | null>(null);
  // The flyout item may be off the board (an older done item from a shared link): its own record then.
  const flyoutDetail = useQuery({ ...workItemQuery(api, project.id, flyoutItemId ?? ""), enabled: Boolean(flyoutItemId) }).data;
  // Open, move or close the flyout: the URL says which item is open, so a link to it opens the same flyout. j/k and a
  // click on another card while it is open replace the entry, so Back does not step through each item.
  const setFlyout = useCallback((itemId: string | null, replace = false) => {
    const route = { page: "project" as const, id: project.id, tab: "work" as const, ...(itemId ? { item: itemId } : {}) };
    if (replace) replaceRoute(route);
    else go(route);
  }, [project.id]);
  const [editRequest, setEditRequest] = useState(0);
  const [editRequestItemId, setEditRequestItemId] = useState<string | null>(null);
  const [pendingCancels, setPendingCancels] = useState<WorkItem[]>([]);
  const cancelTimers = useRef(new Map<string, number>());
  // The person's preferences (list or board, groups, density, the cancelled and older done items) and the tracking
  // mode of the project (threads only, simple issues or workflow) choose the layout.
  const personal = usePreferences(api, project.id);
  const preferences = personal.preferences;
  const layout = workLayout(trackingModeOf(project), preferences);
  const compact = preferences.density === "compact";
  const cardRefs = useRef(new Map<string, HTMLElement>());
  const writable = project.state === "active" && allows(project.role, "write");
  const flyoutInset = boardFlyoutInset(useSidePanelMode(), Boolean(flyoutItemId));
  const columns = useMemo(() => workBoardColumns(preferences.showCancelled), [preferences.showCancelled]);
  const groups = useMemo((): WorkGroup<WorkItem>[] => {
    const all = items ?? [];
    if (layout === "threads") return [];
    if (layout === "simple") return simpleIssueGroups(all, preferences);
    if (layout === "list") return workListGroups(all, preferences, WORK_STATE_LABELS);
    return columns.map((state) => ({ key: state, label: WORK_STATE_LABELS[state], state, items: workItemsForColumn(all, state, preferences.showOlderDone) }));
  }, [layout, columns, items, preferences]);
  const visibleItems = useMemo(() => groups.flatMap(({ items: groupItems }) => groupItems), [groups]);
  // A new item: Proposed or Ready in a workflow project; in simple issues an open item is Ready.
  const createStateOf = (group: WorkGroup<WorkItem>): "proposed" | "ready" | null =>
    layout === "simple" ? (group.key === "open" ? "ready" : null)
      : group.state === "proposed" || group.state === "ready" ? group.state : null;
  const refreshBoard = useCallback(() => void settleWork(queryClient, project.id), [queryClient, project.id]);
  // Each action is a mutation: it moves the card at once where it can, moves it back on an error, and reads the
  // board again when it settles.
  const run = useCallback(async (action: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await action();
      setProblem(null);
    } catch (error) {
      setProblem(describe(error));
    } finally {
      setBusy(false);
    }
  }, []);

  // The board options of earlier versions lived in this browser: move them to the person's preferences once.
  const legacyMoved = useRef(false);
  const { ready: preferencesReady, document: preferenceDocument, save: savePreferences } = personal;
  useEffect(() => {
    if (!preferencesReady || legacyMoved.current) return;
    legacyMoved.current = true;
    const legacy = readLegacyWorkBoardPreferences(personId);
    if (!legacy) return;
    const values = legacyValuesToMove(legacy, preferenceDocument);
    if (Object.keys(values).length === 0) dropLegacyWorkBoardPreferences(personId);
    else void savePreferences(values, null).then(() => dropLegacyWorkBoardPreferences(personId), () => undefined);
  }, [preferencesReady, preferenceDocument, personId, savePreferences]);
  useEffect(() => () => {
    for (const timer of cancelTimers.current.values()) window.clearTimeout(timer);
    cancelTimers.current.clear();
  }, []);
  // The item of the flyout is the focused item: j/k move from it, and Ctrl+K lists it.
  useEffect(() => {
    if (flyoutItemId) setFocusedId(flyoutItemId);
  }, [flyoutItemId]);

  const updatePreferences = personal.update;
  const queueCancel = useCallback((item: WorkItem) => {
    if (cancelTimers.current.has(item.id)) return;
    const timer = window.setTimeout(() => {
      cancelTimers.current.delete(item.id);
      setPendingCancels((current) => current.filter((candidate) => candidate.id !== item.id));
      void run(() => workAction.mutateAsync({ action: "cancel", item }));
    }, 8_000);
    cancelTimers.current.set(item.id, timer);
    setPendingCancels((current) => [...current.filter((candidate) => candidate.id !== item.id), item]);
  }, [workAction, run]);
  const undoCancel = (itemId: string) => {
    const timer = cancelTimers.current.get(itemId);
    if (timer !== undefined) window.clearTimeout(timer);
    cancelTimers.current.delete(itemId);
    setPendingCancels((current) => current.filter((item) => item.id !== itemId));
  };
  const focusItem = (itemId: string) => {
    setFocusedId(itemId);
    if (flyoutItemId && flyoutItemId !== itemId) setFlyout(itemId, true);
  };
  const focusRelative = useCallback((direction: -1 | 1) => {
    if (visibleItems.length === 0) return;
    const currentIndex = visibleItems.findIndex((item) => item.id === focusedId);
    const nextIndex = currentIndex < 0
      ? direction > 0 ? 0 : visibleItems.length - 1
      : (currentIndex + direction + visibleItems.length) % visibleItems.length;
    const nextId = visibleItems[nextIndex]!.id;
    // j/k: the item's data loads while the focus moves, so its flyout shows it at once.
    prefetchWorkItem(queryClient, api, project.id, nextId);
    window.requestAnimationFrame(() => cardRefs.current.get(nextId)?.focus());
  }, [visibleItems, focusedId, queryClient, api, project.id]);
  const itemFor = useCallback((itemId: string): WorkItem | undefined =>
    items?.find((candidate) => candidate.id === itemId) ?? (flyoutDetail?.id === itemId ? flyoutDetail : undefined), [items, flyoutDetail]);
  const runShortcut = useCallback((action: WorkItemShortcut, itemId: string) => {
    setNotice(null);
    if (action === "close-peek") {
      if (flyoutItemId) setFlyout(null);
      return;
    }
    if (action === "focus-next") {
      focusRelative(1);
      return;
    }
    if (action === "focus-previous") {
      focusRelative(-1);
      return;
    }
    const item = itemFor(itemId);
    if (!item) return;
    const currentDispatch = latestDispatchForItem(dispatches, item.id);
    if (action === "peek") {
      setFlyout(flyoutItemId === item.id ? null : item.id);
    } else if (action === "copy-link") {
      void copyWorkItemLink(project.id, item.id).then(() => setNotice("Link copied."), (error) => setProblem(describe(error)));
    } else if (action === "start-thread" && writable && canStartWorkThread(item) && (!currentDispatch || currentDispatch.state === "settled")) {
      // "Start a thread about this": a work thread bound to the item, then its page.
      void run(async () => {
        const thread = await createThread.mutateAsync({ projectId: project.id, input: workThreadInput(item, crypto.randomUUID()) });
        go({ page: "thread", projectId: project.id, threadId: thread.id });
      });
    } else if (action === "open") {
      go({ page: "item", projectId: project.id, itemId: item.id });
    } else if (action === "promote" && writable && item.state === "proposed") {
      void run(() => workAction.mutateAsync({ action: "promote", item }));
    } else if (action === "start" && writable && item.state === "ready" && api.dispatchEnabled) {
      if (currentDispatch?.state === "held") void run(() => dispatchAction.mutateAsync({ action: "resume", itemId: item.id }));
      else if (!currentDispatch || currentDispatch.state === "settled") void run(() => dispatchAction.mutateAsync({ action: "start", itemId: item.id }));
    } else if (action === "done" && writable && item.state === "in_review") {
      void run(() => workAction.mutateAsync({ action: "complete", item }));
    } else if (action === "return" && writable && item.state === "in_review") {
      void run(() => workAction.mutateAsync({ action: "return", item }));
    } else if (action === "open-pull-request") {
      const url = workCardPullRequests(item.submission).map((pullRequest) => pullRequestHref(pullRequest.url)).find((value): value is string => value !== null);
      if (url) window.open(url, "_blank", "noopener,noreferrer");
    } else if (action === "cancel" && writable && item.state !== "done" && item.state !== "cancelled") {
      queueCancel(item);
    } else if (action === "edit" && writable && item.state !== "done" && item.state !== "cancelled") {
      setEditRequestItemId(item.id);
      setEditRequest((request) => request + 1);
    }
  }, [api, itemFor, dispatches, project.id, queueCancel, run, focusRelative, writable, workAction, dispatchAction, createThread, flyoutItemId, setFlyout]);
  // Ctrl+K and the keys act on the flyout item while the flyout is open, else on the focused card.
  const focusedItem = (flyoutItemId ? itemFor(flyoutItemId) : focusedId ? itemFor(focusedId) : undefined) ?? null;
  const focusedDispatchState = focusedItem ? latestDispatchForItem(dispatches, focusedItem.id)?.state : undefined;
  useEffect(() => {
    onFocusedWorkItemChange(focusedItem, focusedItem ? (action) => runShortcut(action, focusedItem.id) : null, focusedItem ? {
      view: flyoutItemId ? "flyout" : "card",
      canStartThread: canStartWorkThread(focusedItem) && (!focusedDispatchState || focusedDispatchState === "settled"),
    } : undefined);
  }, [focusedItem, focusedDispatchState, flyoutItemId, onFocusedWorkItemChange, runShortcut]);
  useEffect(() => () => onFocusedWorkItemChange(null, null), [onFocusedWorkItemChange]);
  useEffect(() => {
    if (focusedId && !visibleItems.some((item) => item.id === focusedId)) setFocusedId(null);
  }, [focusedId, visibleItems]);

  const error = itemsError ?? dispatchesError ?? needsYouError ?? problem;

  const showStateChip = layout === "list" && preferences.groupBy !== "status";
  const renderCard = (item: WorkItem) => {
    const dispatch = latestDispatchForItem(dispatches, item.id);
    const waiting = needsYou?.some((card) => card.kind === "dispatch_question" && card.itemId === item.id) ?? false;
    const sessionChip = workCardSessionChip({ dispatchState: dispatch?.state, hasSession: Boolean(dispatch?.sessionId), waiting, sandSessionConfigured: api.sandSessionConfigured });
    const pullRequests = workCardPullRequests(item.submission);
    const firstPullRequest = pullRequests[0];
    const firstPullRequestUrl = firstPullRequest ? pullRequestHref(firstPullRequest.url) : null;
    // The pull request chip already names its repository: show the repository only once.
    const repository = firstPullRequest && workCardRepository(item) === firstPullRequest.repository ? null : workCardRepository(item);
    const nextAction: { label: string; action: WorkItemShortcut } | null = !writable ? null
      : item.state === "proposed" ? { label: "Promote", action: "promote" }
        : item.state === "ready" && api.dispatchEnabled && (!dispatch || dispatch.state === "held" || dispatch.state === "settled")
          ? { label: dispatch?.state === "held" ? "Resume session" : "Start session", action: "start" }
          : item.state === "in_review" ? { label: "Done", action: "done" } : null;
    const moreActions: { label: string; action: WorkItemShortcut }[] = [];
    if (writable && item.state === "in_review") moreActions.push({ label: "Return", action: "return" });
    if (firstPullRequestUrl) moreActions.push({ label: "Open pull request", action: "open-pull-request" });
    if (writable && item.state !== "done" && item.state !== "cancelled") {
      moreActions.push({ label: "Edit", action: "edit" }, { label: "Cancel", action: "cancel" });
    }
    // A list that does not group by state says the state of each item; simple issues show no states.
    const stateChip = showStateChip ? WORK_STATE_LABELS[item.state] : null;
    const hasChips = stateChip !== null || item.priority !== 0 || sessionChip !== null || firstPullRequest !== undefined || repository !== null || item.dependencyCount > 0;
    const selected = focusedId === item.id || flyoutItemId === item.id;
    // The board draws a card for each item; the list draws a plain row with a hairline under it (the list's divide-y)
    // and a hover background, the title first and the chips on the same line.
    const row = layout !== "board";
    const chips = hasChips && <div className={row ? "flex shrink-0 items-center gap-1" : "flex flex-wrap items-center gap-1"}>
      {stateChip && <Badge tone="outline">{stateChip}</Badge>}
      {item.priority !== 0 && <Badge tone="outline">priority {item.priority}</Badge>}
      {sessionChip && <span className="inline-flex max-w-full items-center gap-1 rounded border border-border px-1.5 py-px text-[11px] leading-4" aria-label={`Session ${sessionChip.label}`}><span aria-hidden="true" className={`size-1.5 shrink-0 rounded-full ${SESSION_CHIP_DOT[sessionChip.tone]}`} />{sessionChip.label}</span>}
      {firstPullRequest && (firstPullRequestUrl
        ? <a className="max-w-full truncate rounded border border-border px-1.5 py-px text-[11px] leading-4 underline" href={firstPullRequestUrl} target="_blank" rel="noreferrer" onClick={(event) => event.stopPropagation()} title={pullRequestText(firstPullRequest)}>{pullRequestText(firstPullRequest)}</a>
        : <span className="max-w-full truncate rounded border border-border px-1.5 py-px text-[11px] leading-4" title="Pull request address unavailable">{pullRequestText(firstPullRequest)}</span>)}
      {repository && <Badge tone="outline" className={row ? "max-w-48 truncate" : "max-w-full truncate"} title={repository}>{repository}</Badge>}
      {item.dependencyCount > 0 && <span className="text-[11px] text-muted-foreground">{item.dependencyCount} dependencies</span>}
    </div>;
    return <article key={item.id} ref={(node) => { if (node) cardRefs.current.set(item.id, node); else cardRefs.current.delete(item.id); }} tabIndex={0} onFocus={() => focusItem(item.id)} onPointerEnter={() => prefetchWorkItem(queryClient, api, project.id, item.id)} onClick={(event) => {
      if ((event.target as HTMLElement).closest("button, a, summary, input")) return;
      focusItem(item.id);
      setFlyout(item.id, Boolean(flyoutItemId));
    }} aria-label={`${item.title}, ${layout === "simple" ? (isClosed(item.state) ? "Closed" : "Open") : WORK_STATE_LABELS[item.state]}`} aria-current={flyoutItemId === item.id ? "true" : undefined}
      className={row
        ? `group relative flex min-w-0 items-center gap-3 px-3 ${compact ? "min-h-8 py-1" : "min-h-10 py-2"} focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring ${selected ? "bg-accent" : "hover:bg-accent/60"}`
        : `group relative flex flex-col rounded-md border bg-background shadow-sm ${compact ? "gap-1 px-2 py-1" : "gap-1.5 px-2.5 py-2"} focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${selected ? "border-foreground/50" : "border-border"}`}>
      <h4 className={row ? "min-w-0 flex-1 truncate text-sm font-medium" : `break-words text-sm leading-snug font-medium ${compact ? "line-clamp-1" : "line-clamp-3"}`}>{item.title}</h4>
      {chips}
      {(nextAction || moreActions.length > 0) && <div className={`absolute ${row ? "top-1/2 right-2 -translate-y-1/2" : "right-1.5 bottom-1.5"} hidden items-center gap-1 rounded-md border border-border bg-background p-0.5 shadow-sm group-hover:flex group-focus-within:flex`}>
        {nextAction && <Button size="sm" variant="ghost" className="h-7 px-2 text-xs" disabled={busy} onClick={() => runShortcut(nextAction.action, item.id)}>{nextAction.label}</Button>}
        {moreActions.length > 0 && <details className="relative">
          <summary aria-label={`More actions for ${item.title}`} title="More actions" className="flex size-7 cursor-pointer list-none items-center justify-center rounded hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">...</summary>
          <div className="absolute right-0 z-10 mt-1 flex min-w-36 flex-col rounded-md border border-border bg-background p-1 shadow-lg">
            {moreActions.map(({ label, action }) => <button key={action} type="button" disabled={busy} onClick={() => runShortcut(action, item.id)} className="rounded px-2 py-1.5 text-left text-xs hover:bg-accent disabled:opacity-50">{label}</button>)}
          </div>
        </details>}
      </div>}
    </article>;
  };
  const addButton = (state: "proposed" | "ready", label: string) => writable && onNewWorkItem && <button type="button" aria-label={`Add item to ${label}`} title={`Add item to ${label}`} onClick={() => onNewWorkItem(state)} className="flex size-6 items-center justify-center rounded hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">+</button>;

  if (layout === "threads") {
    return <section className="flex min-w-0 flex-col gap-3">
      <h2 className="type-section-title">Work</h2>
      <p className="max-w-prose text-sm text-muted-foreground">
        {project.name} tracks work in threads only: there are no work items. The lead and the threads hold the work.
        {allows(project.role, "admin") ? " An owner can turn on simple issues or a workflow in the project settings." : " An owner can change this in the project settings."}
      </p>
      <p><a className="text-sm underline" href={routeHash({ page: "project", id: project.id, tab: "settings" })}>Project settings</a></p>
    </section>;
  }

  return (
    <section className="flex min-w-0 flex-col gap-4">
      <header className="flex flex-wrap items-center gap-2">
        <h2 className="type-section-title">{layout === "simple" ? "Issues" : "Work"}</h2>
        <Badge tone="outline">{items?.length ?? 0} items</Badge>
        <div className="ml-auto flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
          {layout !== "simple" && <div role="group" aria-label="Work view" className="inline-flex rounded-md border border-border p-0.5">
            {(["list", "board"] as const).map((view) => <button key={view} type="button" aria-pressed={preferences.workView === view} onClick={() => updatePreferences({ workView: view })}
              className={`rounded px-2 py-0.5 ${preferences.workView === view ? "bg-accent text-foreground" : "hover:bg-accent/60"}`}>{view === "list" ? "List" : "Board"}</button>)}
          </div>}
          {layout === "list" && <label className="inline-flex items-center gap-1.5">Group by
            <select className="rounded border border-border bg-background px-1 py-0.5" value={preferences.groupBy} onChange={(event) => updatePreferences({ groupBy: event.target.value as typeof preferences.groupBy })}>
              <option value="status">Status</option><option value="priority">Priority</option><option value="none">No groups</option>
            </select>
          </label>}
          <label className="inline-flex items-center gap-1.5"><input type="checkbox" checked={preferences.showCancelled} onChange={(event) => updatePreferences({ showCancelled: event.target.checked })} />Show cancelled</label>
          <label className="inline-flex items-center gap-1.5"><input type="checkbox" checked={preferences.showOlderDone} onChange={(event) => updatePreferences({ showOlderDone: event.target.checked })} />{layout === "simple" ? "Show older closed" : "Show older Done"}</label>
          {writable && onNewWorkItem && <Button size="sm" variant="default" title="New work item (C)" onClick={() => onNewWorkItem(null)}>
            New work item <kbd className="font-mono text-[11px] opacity-60">C</kbd>
          </Button>}
        </div>
      </header>
      <Problem message={error} />
      {notice && <p role="status" className="text-xs text-muted-foreground">{notice}</p>}
      {!items && !itemsError && <DelayedPending label="Loading work…" className="text-sm" />}
      {layout === "board" ? <>
        {/* A board narrower than 60rem (a small screen, or a side panel next to it) scrolls sideways in its own box,
            never the page; a wider one has its full width, and the column headers stay under the project header (a
            sideways scroll box would stop them, so in one they do not stick). A container query: the width of the
            board, not of the screen. Below 1440 px an open flyout covers the right side: the board then scrolls in
            its box with room at its end, so its last column can come out from under the flyout. */}
        <div className="@container min-w-0">
          <div className={`min-w-0 overflow-x-auto ${flyoutInset > 0 ? "" : "@min-[60rem]:overflow-x-visible"}`}>
          <div className="flex">
          <div className={`grid min-w-[60rem] flex-1 gap-3 ${flyoutInset > 0 ? "" : "@min-[60rem]:min-w-0"} ${columns.length === 6 ? "grid-cols-6" : "grid-cols-5"}`}>
            {groups.map((group) => {
              const createState = createStateOf(group);
              return <section key={group.key} aria-label={group.label} className="flex min-h-40 flex-col gap-1.5 rounded-md bg-muted/60 px-1.5 pb-1.5">
                <div className={`z-[5] -mx-1.5 rounded-t-md bg-background ${flyoutInset > 0 ? "" : "sticky top-12 @max-[60rem]:static"}`}>
                  <div className="flex items-center gap-1.5 rounded-t-md bg-muted/60 px-3 py-2">
                    <h3 className="min-w-0 flex-1 truncate text-xs font-semibold">{group.label}</h3>
                    <Badge tone="outline">{group.items.length}</Badge>
                    {createState && addButton(createState, group.label)}
                  </div>
                </div>
                {group.items.map(renderCard)}
                {group.items.length === 0 && <p className="px-1.5 text-xs text-muted-foreground">No items</p>}
              </section>;
            })}
          </div>
          {flyoutInset > 0 && <div aria-hidden="true" className="shrink-0" style={{ width: flyoutInset }} />}
          </div>
          </div>
        </div>
      </> : <div className="flex flex-col gap-6">
        {/* The list: groups one under the other (simple issues: Open and Closed). Each group is a header line and
            plain rows with a hairline between them, no card per item. */}
        {groups.map((group) => {
          const createState = createStateOf(group);
          return <section key={group.key} aria-label={group.label} className="flex flex-col">
            <div className="flex items-center gap-2 rounded-md bg-muted/60 px-3 py-1.5">
              <h3 className="min-w-0 flex-1 truncate text-xs font-semibold">{group.label}</h3>
              <span className="text-xs text-muted-foreground">{group.items.length}</span>
              {createState && addButton(createState, group.label)}
            </div>
            <div className="flex flex-col divide-y divide-border">{group.items.map(renderCard)}</div>
            {group.items.length === 0 && <p className="px-3 py-2 text-xs text-muted-foreground">No items</p>}
          </section>;
        })}
      </div>}
      {/* The flyout: a side panel (layout.tsx). From 1440 px it is a column next to the page, which re-centres in the
          space that is left; from 1920 px a second pane with a divider; below 1440 px it covers the right side. */}
      {flyoutItemId && <SidePanel label="Work item" personId={personId}>
        <ItemPage key={`flyout:${flyoutItemId}`} api={api} projectId={project.id} itemId={flyoutItemId} mode="peek" editRequest={editRequestItemId === flyoutItemId ? editRequest : null}
          onClosePeek={() => setFlyout(null)} onChanged={refreshBoard} onQueueCancel={queueCancel} />
      </SidePanel>}
      {pendingCancels.length > 0 && <div role="status" aria-live="polite" className="fixed right-4 bottom-4 z-40 flex max-w-sm flex-col gap-2 rounded-md border border-border bg-background p-3 shadow-lg">
        {pendingCancels.map((item) => <p key={item.id} className="flex items-center gap-3 text-sm">
          <span className="min-w-0 flex-1">Canceling “{item.title}” in 8 seconds.</span>
          <Button size="sm" variant="outline" onClick={() => undoCancel(item.id)}>Undo</Button>
        </p>)}
      </div>}
    </section>
  );
}

