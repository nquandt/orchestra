// The work board of a project: its own chunk (React.lazy in pages.tsx), loaded on the first open or a hover.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { allows, type Project, type WorkItem } from "@orchestra/orchestra-contract";

import { Columns3, Filter, GitBranch, GitPullRequest, Hash, List, SlidersHorizontal, UsersRound } from "lucide-react";
import { Avatar, FilterButton, SegmentedGroup, Status, Tag, type StatusState } from "@orchestra/ui-session";
import { MenuItem } from "@orchestra/ui-session/components/ui/menu.tsx";
import { Button } from "@orchestra/ui-session/components/ui/button.tsx";

import { describe, type OrchestraApi } from "./api.ts";
import { go, replaceRoute, routeHash } from "./route.ts";
import { WORK_STATE_LABELS, workCardPullRequests } from "./project-tabs.tsx";

import { pullRequestHref, pullRequestText } from "./submission.tsx";
import { workBoardColumns, workCardRepository, workCardSessionChip, workItemsForColumn, dependencyCountText, type WorkCardSessionTone } from "./work-board-model.ts";
import { dropLegacyWorkBoardPreferences, legacyValuesToMove, readLegacyWorkBoardPreferences } from "./work-board-preferences.ts";
import { usePreferences } from "./use-preferences.ts";
import { isClosed, simpleIssueGroups, trackingModeOf, workLayout, workListGroups, type WorkGroup } from "./work-view-model.ts";
import type { WorkItemShortcut } from "./shortcut-registry.ts";
import { workItemKey } from "./work-item-model.ts";
import { Problem } from "./pending.tsx";
import { settleWork } from "./queries.ts";
import { needsYouQuery, prefetchWorkItem, submissionsQuery, useCreateThread, useDispatchAction, useWorkAction, workBoardQuery, workItemQuery } from "./queries.ts";
import { membersQuery, workLabelsQuery } from "./queries.ts";
import { memberDisplayName, PersonAvatar, WorkLabelTag } from "./work-metadata.tsx";
import { copyWorkItemLink, ItemPage, type CurrentWorkItemChange } from "./item-page.tsx";
import { canStartWorkThread, workThreadInput } from "./thread-kind.ts";
import { QuietProjectSkeleton, SidePanel, useSidePanelMode } from "./layout.tsx";
import { boardFlyoutInset } from "./layout-model.ts";

export function latestDispatchForItem<T extends { itemId: string }>(dispatches: readonly T[] | null | undefined, itemId: string): T | undefined {
  if (!dispatches) return undefined;
  for (let index = dispatches.length - 1; index >= 0; index--) {
    const dispatch = dispatches[index];
    if (dispatch?.itemId === itemId) return dispatch;
  }
  return undefined;
}

const WORK_STATUS: Record<WorkItem["state"], StatusState> = {
  proposed: "proposed",
  ready: "ready",
  in_work: "running",
  in_review: "inReview",
  done: "done",
  cancelled: "failed",
};

const SESSION_STATUS: Record<WorkCardSessionTone, StatusState> = { info: "running", warn: "needsYou", danger: "failed" };
type WorkAssigneeFilter = { kind: "mine" } | { kind: "person"; userId: string } | { kind: "agent"; name: string } | { kind: "agent-run" } | { kind: "unassigned" };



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
  const labelsResult = useQuery(workLabelsQuery(api, project.id));
  const membersResult = useQuery(membersQuery(api, project.id));
  const dispatchesResult = useQuery(submissionsQuery(api, project.id));
  const needsYouResult = useQuery(needsYouQuery(api));
  const items = itemsResult.data;
  const dispatches = dispatchesResult.data;
  const needsYou = needsYouResult.data;
  const labels = labelsResult.data ?? [];
  const members = membersResult.data ?? [];
  const labelsAvailable = labelsResult.data !== null && labelsResult.data !== undefined;
  const hasAgentAssignees = (items ?? []).some((item) => Boolean(item.agentAssignee));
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
  const [stateFilter, setStateFilter] = useState<WorkItem["state"] | null>(null);
  const [repoFilter, setRepoFilter] = useState<string | null>(null);
  const [assigneeFilter, setAssigneeFilter] = useState<WorkAssigneeFilter | null>(null);
  const [labelFilter, setLabelFilter] = useState<string | null>(null);
  const [assigneeKind, setAssigneeKind] = useState<"everyone" | "people" | "agents">("everyone");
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
  const filteredGroups = useMemo(() => groups.map((group) => ({
    ...group,
    items: group.items.filter((item) => {
      if (stateFilter && item.state !== stateFilter) return false;
      if (repoFilter && workCardRepository(item) !== repoFilter) return false;
      if (labelFilter && !item.labels?.some((label) => label.id === labelFilter)) return false;
      const dispatch = latestDispatchForItem(dispatches, item.id);
      const activeAgentRun = item.claimHolder !== null || Boolean(dispatch && dispatch.state !== "settled");
      if (assigneeKind === "people" && !item.sponsorUserId) return false;
      if (assigneeKind === "agents" && !item.agentAssignee && !activeAgentRun) return false;
      if (assigneeFilter?.kind === "mine" && item.sponsorUserId !== personId) return false;
      if (assigneeFilter?.kind === "person" && item.sponsorUserId !== assigneeFilter.userId) return false;
      if (assigneeFilter?.kind === "agent" && item.agentAssignee !== assigneeFilter.name) return false;
      if (assigneeFilter?.kind === "agent-run" && !activeAgentRun) return false;
      if (assigneeFilter?.kind === "unassigned" && (item.sponsorUserId || item.agentAssignee || activeAgentRun)) return false;
      return true;
    }),
  })).filter((group) => layout !== "board" || !hasAgentAssignees || group.items.length > 0),
  [groups, stateFilter, repoFilter, assigneeFilter, assigneeKind, labelFilter, dispatches, personId, layout, hasAgentAssignees]);
  const visibleItems = useMemo(() => filteredGroups.flatMap(({ items: groupItems }) => groupItems), [filteredGroups]);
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
    // The pull request icon already names its repository: show the repository only once.
    const repository = firstPullRequest && workCardRepository(item) === firstPullRequest.repository ? null : workCardRepository(item);
    const activeAgentRun = item.claimHolder !== null || Boolean(dispatch && dispatch.state !== "settled");
    const hasAgentAssignee = Boolean(item.agentAssignee || activeAgentRun);
    const sponsor = members.find((member) => member.userId === item.sponsorUserId);
    const sponsorAvatar = item.sponsorUserId ? (sponsor
      ? <PersonAvatar member={sponsor} />
      : <Avatar kind="person" size="sm" initials="?" label="Project member" />) : null;
    const assigneeAvatars = (sponsorAvatar || hasAgentAssignee) && <span className="inline-flex shrink-0 items-center gap-[3px]">
      {sponsorAvatar}
      {item.agentAssignee
        ? <Avatar kind="agent" size="sm" label={item.agentAssignee} />
        : hasAgentAssignee && <Avatar kind="agent" size="sm" label="Agent run" />}
    </span>;
    const labelTags = (item.labels ?? []).map((label) => <WorkLabelTag key={label.id} label={label} />);
    const statusGlyph = layout === "simple" ? null : <Status state={layout === "board" && sessionChip ? SESSION_STATUS[sessionChip.tone] : WORK_STATUS[item.state]} label={layout === "board" && sessionChip ? sessionChip.label : WORK_STATE_LABELS[item.state]} glyphOnly />;
    const sessionStatus = sessionChip && <Status state={SESSION_STATUS[sessionChip.tone]} label={sessionChip.label} />;
    const repositoryTag = repository && <Tag className="max-w-full truncate font-mono" title={repository}>{repository}</Tag>;
    const pullRequest = firstPullRequest && (firstPullRequestUrl
      ? <a href={firstPullRequestUrl} target="_blank" rel="noreferrer" onClick={(event) => event.stopPropagation()} title={pullRequestText(firstPullRequest)} aria-label={`Pull request ${pullRequestText(firstPullRequest)}`} className="inline-flex items-center gap-1 whitespace-nowrap text-xs text-muted-foreground hover:text-foreground">
        <GitPullRequest className="size-3 shrink-0" /><span>#{firstPullRequest.number}</span>
      </a>
      : <span title="Pull request address unavailable" className="inline-flex items-center gap-1 whitespace-nowrap text-xs text-muted-foreground"><GitPullRequest className="size-3 shrink-0" /><span>#{firstPullRequest.number}</span></span>);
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
    const stateResult = showStateChip && <Status state={WORK_STATUS[item.state]} label={WORK_STATE_LABELS[item.state]} />;
    const selected = focusedId === item.id || flyoutItemId === item.id;
    const row = layout !== "board";
    const chips = (stateResult || item.priority !== 0 || sessionStatus || pullRequest || repositoryTag || labelTags.length > 0 || item.dependencyCount > 0) && <div className="flex shrink-0 items-center gap-2">
      {stateResult}
      {item.priority !== 0 && <span className="whitespace-nowrap text-xs text-muted-foreground">Priority {item.priority}</span>}
      {labelTags}
      {sessionStatus}
      {repositoryTag}
      {pullRequest}
      {item.dependencyCount > 0 && <span className="whitespace-nowrap text-xs text-muted-foreground">{dependencyCountText(item.dependencyCount)}</span>}
    </div>;
    return <article key={item.id} ref={(node) => { if (node) cardRefs.current.set(item.id, node); else cardRefs.current.delete(item.id); }} tabIndex={0} onFocus={() => focusItem(item.id)} onPointerEnter={() => prefetchWorkItem(queryClient, api, project.id, item.id)} onClick={(event) => {
      if ((event.target as HTMLElement).closest("button, a, summary, input")) return;
      focusItem(item.id);
      setFlyout(item.id, Boolean(flyoutItemId));
    }} aria-label={`${item.title}, ${layout === "simple" ? (isClosed(item.state) ? "Closed" : "Open") : WORK_STATE_LABELS[item.state]}`} aria-current={flyoutItemId === item.id ? "true" : undefined}
      className={row
        ? `group relative flex min-w-0 items-center gap-3 px-3 ${compact ? "min-h-8 py-1" : "min-h-10 py-2"} focus-inset ${selected ? "bg-accent" : "hover:bg-accent/60"}`
        : `group relative flex w-full flex-col gap-1 rounded-md border px-3 py-2 text-left ${compact ? "min-h-0" : "min-h-[68px]"} ${selected ? "border-border-strong bg-selection" : "border-border bg-card hover:border-border-strong"}`}>
      {row ? <>
        {statusGlyph}
        <h4 className="min-w-0 flex-1 truncate text-sm font-medium">{item.title}</h4>
        {chips}
      </> : <>
        <div className="flex min-w-0 items-center gap-2">
          <span className="truncate font-mono text-xs text-faint" title={item.id}>{workItemKey(item.id)}</span>
          <span className="flex-1" />
          {assigneeAvatars}
        </div>
        <div className="flex min-w-0 items-start gap-2 text-[13px] leading-5 font-medium">
          {statusGlyph}
          <span className={compact ? "line-clamp-1 break-words" : "line-clamp-3 break-words"}>{item.title}</span>
        </div>
        <div className="mt-1 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
          {labelTags}
          {repositoryTag}
          {pullRequest}
          <span className="ml-auto">{sessionStatus}</span>
        </div>
      </>}
      {(nextAction || moreActions.length > 0) && <div className={`absolute ${row ? "top-1/2 right-2 -translate-y-1/2" : "right-1.5 bottom-1.5"} hidden items-center gap-1 rounded-md border border-border bg-background p-0.5 shadow-sm group-hover:flex group-focus-within:flex`}>
        {nextAction && <Button size="sm" variant="ghost" className="h-7 px-2 text-xs" disabled={busy} onClick={() => runShortcut(nextAction.action, item.id)}>{nextAction.label}</Button>}
        {moreActions.length > 0 && <details className="relative">
          <summary aria-label={`More actions for ${item.title}`} title="More actions" className="flex size-7 cursor-pointer list-none items-center justify-center rounded hover:bg-accent">...</summary>
          <div className="absolute right-0 z-10 mt-1 flex min-w-36 flex-col rounded-md border border-border bg-background p-1 shadow-lg">
            {moreActions.map(({ label, action }) => <button key={action} type="button" disabled={busy} onClick={() => runShortcut(action, item.id)} className="rounded px-2 py-1.5 text-left text-xs hover:bg-accent disabled:opacity-50">{label}</button>)}
          </div>
        </details>}
      </div>}
    </article>;
  };
  const addButton = (state: "proposed" | "ready", label: string) => writable && onNewWorkItem && <button type="button" aria-label={`Add item to ${label}`} title={`Add item to ${label}`} onClick={() => onNewWorkItem(state)} className="flex size-6 items-center justify-center rounded hover:bg-accent">+</button>;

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

  const repositories = useMemo(() => [...new Set((items ?? []).map(workCardRepository).filter((repository): repository is string => repository !== null))].sort(), [items]);
  const renderStateOptions = (close: () => void) => <>
    {Object.entries(WORK_STATE_LABELS).map(([state, label]) => <MenuItem key={state} onClick={() => { setStateFilter(state as WorkItem["state"]); close(); }}>
      <Status state={WORK_STATUS[state as WorkItem["state"]]} label={label} glyphOnly />{label}
    </MenuItem>)}
  </>;
  const agentNames = [...new Set((items ?? []).map((item) => item.agentAssignee).filter((name): name is string => Boolean(name)))].sort();
  const sponsoredAgentsCount = new Set((items ?? [])
    .filter((item) => item.sponsorUserId === personId)
    .map((item) => item.agentAssignee)
    .filter((name): name is string => Boolean(name))).size;
  const renderAssigneeOptions = (close: () => void) => <>
    {labelsAvailable && <MenuItem onClick={() => { setAssigneeFilter({ kind: "mine" }); close(); }}>Mine</MenuItem>}
    {labelsAvailable && members.map((member) => <MenuItem key={member.userId} onClick={() => { setAssigneeFilter({ kind: "person", userId: member.userId }); close(); }}>
      <PersonAvatar member={member} />{memberDisplayName(member)}
    </MenuItem>)}
    {labelsAvailable && agentNames.map((name) => <MenuItem key={name} onClick={() => { setAssigneeFilter({ kind: "agent", name }); close(); }}>
      <Avatar kind="agent" size="sm" label={name} />{name}
    </MenuItem>)}
    <MenuItem onClick={() => { setAssigneeFilter({ kind: "agent-run" }); close(); }}><Avatar kind="agent" size="sm" />Agent run</MenuItem>
    <MenuItem onClick={() => { setAssigneeFilter({ kind: "unassigned" }); close(); }}>Not assigned</MenuItem>
  </>;
  const renderLabelOptions = (close: () => void) => !labelsAvailable
    ? <p className="px-3 py-2 text-xs text-muted-foreground">Labels are not available on this server.</p>
    : labels.length === 0
      ? <p className="px-3 py-2 text-xs text-muted-foreground">No project labels.</p>
      : labels.map((label) => <MenuItem key={label.id} onClick={() => { setLabelFilter(label.id); close(); }}><WorkLabelTag label={label} /></MenuItem>);
  const assigneeFilterValue = assigneeFilter?.kind === "person"
    ? memberDisplayName(members.find((member) => member.userId === assigneeFilter.userId) ?? { login: null, you: false })
    : assigneeFilter?.kind === "agent" ? assigneeFilter.name
      : assigneeFilter?.kind === "agent-run" ? "Agent run"
        : assigneeFilter?.kind === "mine" ? "Mine"
          : assigneeFilter?.kind === "unassigned" ? "Not assigned" : undefined;
  const selectedLabel = labels.find((label) => label.id === labelFilter);
  const renderRepoOptions = (close: () => void) => repositories.length > 0
    ? repositories.map((repository) => <MenuItem key={repository} onClick={() => { setRepoFilter(repository); close(); }}><GitBranch />{repository}</MenuItem>)
    : <p className="px-3 py-2 text-xs text-muted-foreground">No repository on the visible items.</p>;


  if (!items && !itemsError) return <QuietProjectSkeleton kind="work" />;
  return (
    <section className="-mx-4 -mt-6 flex min-w-0 flex-col gap-0 sm:-mx-6">
      <header className="flex h-11 min-w-0 shrink-0 items-center gap-1 overflow-x-auto border-b border-border px-3 sm:px-4">
        {layout !== "simple" && <SegmentedGroup aria-label="Work view" value={preferences.workView}
          onChange={(value) => updatePreferences({ workView: value as "board" | "list" })}
          options={[
            { value: "board", label: "Board", icon: <Columns3 /> },
            { value: "list", label: "List", icon: <List /> },
          ]} />}
        {labelsAvailable && hasAgentAssignees && <SegmentedGroup aria-label="Assignee kind" value={assigneeKind}
          onChange={(value) => setAssigneeKind(value as "everyone" | "people" | "agents")}
          options={[
            { value: "everyone", label: "Everyone" },
            { value: "people", label: "People" },
            { value: "agents", label: "Agents" },
          ]} />}
        {stateFilter === null
          ? <FilterButton label="State" icon={Filter} menuClassName="w-56">{renderStateOptions}</FilterButton>
          : <FilterButton label="State" icon={Filter} value={WORK_STATE_LABELS[stateFilter]} onClear={() => setStateFilter(null)} menuClassName="w-56">{renderStateOptions}</FilterButton>}
        {assigneeFilterValue === undefined
          ? <FilterButton label="Assignee" icon={UsersRound} menuClassName="w-56">{renderAssigneeOptions}</FilterButton>
          : <FilterButton label="Assignee" icon={UsersRound} value={assigneeFilterValue} onClear={() => setAssigneeFilter(null)} menuClassName="w-56">{renderAssigneeOptions}</FilterButton>}
        {assigneeFilter?.kind === "mine" && <span className="type-meta shrink-0 whitespace-nowrap">
          {sponsoredAgentsCount > 0 ? `Mine: yours and the ${sponsoredAgentsCount} agent${sponsoredAgentsCount === 1 ? "" : "s"} you sponsor` : "Mine: yours"}
        </span>}
        {selectedLabel
          ? <FilterButton label="Label" icon={Hash} value={selectedLabel.name} onClear={() => setLabelFilter(null)} menuClassName="w-56">{renderLabelOptions}</FilterButton>
          : <FilterButton label="Label" icon={Hash} menuClassName="w-56">{renderLabelOptions}</FilterButton>}
        {!hasAgentAssignees && (repoFilter === null
          ? <FilterButton label="Repo" icon={GitBranch} menuClassName="w-64">{renderRepoOptions}</FilterButton>
          : <FilterButton label="Repo" icon={GitBranch} value={repoFilter} onClear={() => setRepoFilter(null)} menuClassName="w-64">{renderRepoOptions}</FilterButton>)}
        <span className="flex-1" />
        <FilterButton label="Display" icon={SlidersHorizontal} menuClassName="w-64">
          {() => <div className="flex flex-col gap-2 p-2 text-[13px]">
            {layout === "list" && <label className="flex items-center justify-between gap-3">Group by
              <select aria-label="Group by" className="rounded border border-border bg-background px-2 py-1" value={preferences.groupBy} onChange={(event) => updatePreferences({ groupBy: event.target.value as typeof preferences.groupBy })}>
                <option value="status">Status</option><option value="priority">Priority</option><option value="none">No groups</option>
              </select>
            </label>}
            <label className="flex items-center gap-2"><input type="checkbox" checked={preferences.showCancelled} onChange={(event) => updatePreferences({ showCancelled: event.target.checked })} />Show cancelled</label>
            <label className="flex items-center gap-2"><input type="checkbox" checked={preferences.showOlderDone} onChange={(event) => updatePreferences({ showOlderDone: event.target.checked })} />{layout === "simple" ? "Show older closed" : "Show older Done"}</label>
          </div>}
        </FilterButton>
        <span className="type-meta shrink-0 whitespace-nowrap">{visibleItems.length} {visibleItems.length === 1 ? "item" : "items"}</span>
      </header>
      <Problem message={error} />
      {notice && <p role="status" className="px-6 py-2 text-xs text-muted-foreground">{notice}</p>}
      {layout === "board" ? <div className="@container min-w-0">
        <div className="min-w-0 overflow-x-auto overscroll-x-contain gutter-stable">
          <div className="flex min-w-max gap-4 px-6 py-4">
            {filteredGroups.map((group) => {
              const createState = createStateOf(group);
              const groupState = group.state;
              return <section key={group.key} aria-label={group.label}
                className={`flex min-h-40 shrink-0 flex-col gap-2 ${hasAgentAssignees ? "w-[264px]" : "w-[216px] @min-[62rem]:w-[248px] @min-[90rem]:w-[264px]"}`}>
                <div className="flex h-7 items-center gap-2 px-0.5">
                  {groupState && <Status state={WORK_STATUS[groupState]} label={group.label} glyphOnly />}
                  <h3 className="min-w-0 flex-1 truncate text-sm font-medium">{group.label}</h3>
                  <span className="text-xs tabular-nums text-muted-foreground">{group.items.length}</span>
                  {createState && addButton(createState, group.label)}
                </div>
                {group.items.map(renderCard)}
                {group.items.length === 0 && <p className="px-1 text-xs text-muted-foreground">No items</p>}
              </section>;
            })}
            {flyoutInset > 0 && <div aria-hidden="true" className="shrink-0" style={{ width: flyoutInset }} />}
          </div>
        </div>
      </div> : <div className="flex flex-col gap-6 px-6 py-4">
        {filteredGroups.map((group) => {
          const createState = createStateOf(group);
          return <section key={group.key} aria-label={group.label} className="flex flex-col">
            <div className="flex items-center gap-2 border-b border-border px-3 py-2">
              {group.state && <Status state={WORK_STATUS[group.state]} label={group.label} glyphOnly />}
              <h3 className="min-w-0 flex-1 truncate text-xs font-semibold">{group.label}</h3>
              <span className="text-xs text-muted-foreground">{group.items.length}</span>
              {createState && addButton(createState, group.label)}
            </div>
            <div className="flex flex-col divide-y divide-border">{group.items.map(renderCard)}</div>
            {group.items.length === 0 && <p className="px-3 py-2 text-xs text-muted-foreground">No items</p>}
          </section>;
        })}
      </div>}
      {/* The flyout: a side panel (layout.tsx). From 1440 px it is a column next to the page, which re-centres the page;
          from 1920 px it is a second pane; below 1440 px it covers the right side. */}
      {flyoutItemId && <SidePanel label="Work item" personId={personId} topOffset={93}>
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

