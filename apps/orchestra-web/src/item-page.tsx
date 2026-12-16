// The page and the flyout of a work item: its own chunk (React.lazy), loaded on the first open.
import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type FormEvent, type KeyboardEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, ChevronRight, Flag, GitBranch, GitPullRequest, MessageCircle, X } from "lucide-react";
import { allows, type WorkComment, type WorkCommentList, type WorkItem, type WorkItemDetail } from "@orchestra/orchestra-contract";
import { SessionStore } from "@orchestra/client-core/store.ts";
import type { RequestDecision, SessionSnapshot, StreamEvent } from "@orchestra/client-core/types.ts";
import type { SessionWorkLink } from "@orchestra/orchestra-contract";
import { Avatar, Status, type StatusState } from "@orchestra/ui-session";
import { AgentAssigneeField, PersonAvatar, SponsorPicker, WorkLabelPicker, WorkLabelTag, memberDisplayName } from "./work-metadata.tsx";
import { Button } from "@orchestra/ui-session/components/ui/button.tsx";
import { KeyCap } from "@orchestra/ui-session/components/ui/key-cap.tsx";
import { RequestCard } from "@orchestra/ui-session/components/requests.tsx";
import { Transcript, type TranscriptView } from "@orchestra/ui-session/components/transcript.tsx";
import { sessionPromptText } from "./chat-view-model.ts";
import { userMessageText } from "@orchestra/ui-session/lib/prompt-text.ts";
import { Markdown } from "@orchestra/ui-session/lib/markdown.tsx";
import { Input, Label, Textarea } from "@orchestra/ui-session/components/ui/input.tsx";

import { PageColumn, PageHeader } from "./layout.tsx";
import { relTime } from "@orchestra/ui-session/lib/utils.ts";
import { ApiFailure, describe, type OrchestraApi } from "./api.ts";

import { latestAgentMessage, personLabel, projectTabsFor, requesterLabel, WORK_STATE_LABELS, workCardPullRequests, workCauseText } from "./project-tabs.tsx";
import { ProjectChrome } from "./project-chrome.tsx";
import { usePreferences } from "./use-preferences.ts";

import { heldReasonText, WaitingForAnswer } from "./requests.tsx";
import { pullRequestHref, pullRequestText, SubmissionLinks } from "./submission.tsx";
import { recordNote } from "./work-board-model.ts";
import type { WorkItemShortcut, WorkItemView } from "./shortcut-registry.ts";
import { trackingModeOf, workLayout } from "./work-view-model.ts";
import { agentRunAction, assigneeText, flyoutActivity, itemRepositories, priorityText, statusMoves, statusText, workItemKey, workItemLink, type ActivityRow, type StatusAction } from "./work-item-model.ts";
import { projectChromeWidth } from "./layout-model.ts";

import { DelayedPending, loaded, Problem } from "./pending.tsx";
import { settleWork, useCreateThread } from "./queries.ts";
import { routeHash } from "./route.ts";
import { canStartWorkThread, workThreadInput } from "./thread-kind.ts";
import { itemDispatchQuery, liveChatApi, membersQuery, projectQuery, sandSignInQuery, sessionSnapshotQuery, threadsQuery, useDispatchAction, useLiveSnapshot, useUpdateWorkItem, useWorkAction, workCommentsQuery, workItemQuery, workSessionsQuery, type DispatchAction, type WorkAction } from "./queries.ts";
import { workLabelsQuery } from "./queries.ts";

/** What the shell needs of the current work item for Ctrl+K: the item, a runner of its actions, and where it is. */
export type CurrentWorkItemChange = (item: WorkItem | null, run: ((action: WorkItemShortcut) => void) | null, info?: { view: WorkItemView; canStartThread: boolean }) => void;

/** Copy the link of the full page of an item. */
export function copyWorkItemLink(projectId: string, itemId: string): Promise<void> {
  return navigator.clipboard.writeText(workItemLink(location.href, projectId, itemId));
}

const WORK_STATUS: Record<WorkItem["state"], StatusState> = {
  proposed: "proposed",
  ready: "ready",
  in_work: "running",
  in_review: "inReview",
  done: "done",
  cancelled: "failed",
};

const ACTIVITY_STATUS: Record<"info" | "warn" | "danger" | "ok" | "neutral", StatusState> = {
  info: "running",
  warn: "needsYou",
  danger: "failed",
  ok: "done",
  neutral: "settled",
};

export function ItemPage({ api, projectId, itemId, mode = "page", editRequest = null, onClosePeek, onChanged, onQueueCancel, onCurrentWorkItemChange, onNewWorkItem }: {
  api: OrchestraApi;
  projectId: string;
  itemId: string;
  mode?: "page" | "peek";
  editRequest?: number | null;
  onClosePeek?: () => void;
  onChanged?: () => void;
  onQueueCancel?: (work: WorkItem) => void;
  /** The page (not the flyout) gives the shell its item, so that Ctrl+K lists "This work item". */
  onCurrentWorkItemChange?: CurrentWorkItemChange;
  onNewWorkItem?: (projectId: string, status: "proposed" | "ready" | null) => void;
}) {
  const queryClient = useQueryClient();
  const item = loaded(useQuery(workItemQuery(api, projectId, itemId)));
  const project = loaded(useQuery(projectQuery(api, projectId)));
  const preferences = usePreferences(api, projectId).preferences;
  const members = loaded(useQuery(membersQuery(api, projectId)));
  const threads = loaded(useQuery(threadsQuery(api, projectId)));
  const comments = loaded(useQuery(workCommentsQuery(api, projectId, itemId)));
  const dispatch = loaded(useQuery(itemDispatchQuery(api, projectId, itemId)));
  const dispatchKnown = dispatch.known;
  const linkedSessions = loaded(useQuery({ ...workSessionsQuery(api, projectId, itemId), enabled: mode === "page" }));
  const workAction = useWorkAction(api, projectId);
  const dispatchAction = useDispatchAction(api, projectId);
  const updateWorkItem = useUpdateWorkItem(api, projectId);
  const createThread = useCreateThread(api);
  const [problem, setProblem] = useState<string | null>(null);
  const [agentDraft, setAgentDraft] = useState("");
  const labelsResult = useQuery(workLabelsQuery(api, projectId));
  const labelsAvailable = labelsResult.data !== null && labelsResult.data !== undefined;
  const availableLabels = labelsResult.data ?? [];
  useEffect(() => setAgentDraft(item.value?.agentAssignee ?? ""), [item.value?.agentAssignee]);
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  useEffect(() => {
    if (mode === "peek" && editRequest !== null) setEditing(true);
  }, [editRequest, mode]);
  // The mutations change the board and the item in the cache and read them again; `onChanged` is for the board.
  const run = async (action: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await action();
      setProblem(null);
    } catch (error) {
      setProblem(describe(error));
    } finally {
      setBusy(false);
      void settleWork(queryClient, projectId);
      onChanged?.();
    }
  };
  const act = (action: WorkAction) => () => void run(() => workAction.mutateAsync({ action, item: item.value! }));
  const session = (action: DispatchAction) => () => void run(() => dispatchAction.mutateAsync({ action, itemId }));
  const copyLink = () => void copyWorkItemLink(projectId, itemId).then(() => setNotice("Link copied."), (error) => setProblem(describe(error)));
  // A status change of the flyout or of Ctrl+K: a cancel in the flyout waits for Undo on the board.
  const moveStatus = (action: StatusAction) => {
    const work = item.value;
    if (!work) return;
    if (action === "cancel" && onQueueCancel) onQueueCancel(work);
    else act(action === "done" ? "complete" : action)();
  };
  // "Start a thread about this": a work thread bound to this item (its lead session claims the item), then its page.
  const startThread = () => void run(async () => {
    const thread = await createThread.mutateAsync({ projectId, input: workThreadInput(item.value!, crypto.randomUUID()) });
    location.hash = routeHash({ page: "thread", projectId, threadId: thread.id });
  });

  // Ctrl+K on the page: "This work item" (start a thread, start agent run, change status, copy link).
  const runShortcut = (action: WorkItemShortcut) => {
    const work = item.value;
    if (!work || !project.value) return;
    if (action === "copy-link") return copyLink();
    if (action === "open-pull-request") {
      const url = workCardPullRequests(work.submission).map((pullRequest) => pullRequestHref(pullRequest.url)).find((value): value is string => value !== null);
      if (url) window.open(url, "_blank", "noopener,noreferrer");
      return;
    }
    if (project.value.state !== "active" || !allows(project.value.role, "write")) return;
    const dispatchState = dispatch.value?.state;
    if (action === "start-thread" && canStartWorkThread(work) && (!dispatchState || dispatchState === "settled")) startThread();
    else if (action === "start" && api.dispatchEnabled && work.state === "ready") {
      if (dispatchState === "held") session("resume")();
      else if (!dispatchState || dispatchState === "settled") session("start")();
    } else if (action === "promote" || action === "done" || action === "return" || action === "cancel") moveStatus(action);
    else if (action === "edit" && work.state !== "done" && work.state !== "cancelled") setEditing(true);
  };
  const runShortcutRef = useRef(runShortcut);
  runShortcutRef.current = runShortcut;
  const pageItem = mode === "page" ? item.value ?? null : null;
  const pageDispatchState = dispatch.value?.state;
  useEffect(() => {
    if (!onCurrentWorkItemChange) return;
    onCurrentWorkItemChange(pageItem, pageItem ? (action) => runShortcutRef.current(action) : null, pageItem ? {
      view: "page", canStartThread: canStartWorkThread(pageItem) && (!pageDispatchState || pageDispatchState === "settled"),
    } : undefined);
  }, [onCurrentWorkItemChange, pageItem, pageDispatchState]);
  useEffect(() => () => onCurrentWorkItemChange?.(null, null), [onCurrentWorkItemChange]);

  const boardHref = `#/projects/${encodeURIComponent(projectId)}/work`;
  const backToBoard = <a href={boardHref} aria-label="Back to work board" className="flex size-10 items-center justify-center rounded-md hover:bg-accent"><ArrowLeft className="size-5" /></a>;
  const closePeek = <button type="button" aria-label="Close" title="Close (Esc)" onClick={onClosePeek} className="flex size-8 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground"><X className="size-4" /></button>;
  if (item.error || project.error) {
    const message = item.error ?? project.error;
    if (mode === "peek") return <div className="flex flex-col">
      <header className="flex items-center gap-2 border-b border-border px-4 py-3">
        <h2 className="flex-1 font-semibold">Work item</h2>
        {closePeek}
      </header>
      <div className="px-4 py-3"><Problem message={message} /></div>
    </div>;
    return <div className="flex flex-col">
      <PageHeader width="reading" title="Work item" sub={<a href={boardHref} className="hover:text-foreground hover:underline">Back to work board</a>} back={backToBoard} />
      <PageColumn width="reading" className="py-4"><Problem message={message} /></PageColumn>
    </div>;
  }
  if (!item.value || !project.value) return <DelayedPending label="Loading item…" className={mode === "page" ? "m-4 text-sm" : "p-4 text-sm"} />;
  const work = item.value as WorkItemDetail;
  const projectChrome = projectChromeWidth(projectTabsFor(project.value).map((tab) => tab.id), workLayout(trackingModeOf(project.value), preferences));
  const projectBack = <a href="#/projects" aria-label="Back to projects" className="flex size-10 items-center justify-center rounded-md hover:bg-accent"><ArrowLeft className="size-5" /></a>;
  const repositories = itemRepositories(work.submission);
  const workPullRequests = workCardPullRequests(work.submission);
  const writable = project.value.state === "active" && allows(project.value.role, "write");
  const held = dispatch.value?.state === "held";
  const live = !!dispatch.value && dispatch.value.state !== "settled";
  const assignedToAgent = live;
  const asking = dispatch.value?.state === "active" && dispatch.value.openRequests.length > 0;
  const heldHint = held ? heldReasonText(dispatch.value?.result ?? null) : null;
  const hasSessionDetails = Boolean(dispatch.value || linkedSessions.value?.length || linkedSessions.error);
  const memberList = members.value ?? [];
  const commentItems = comments.value?.items ?? [];
  const activity = flyoutActivity({
    transitions: work.transitions,
    dispatch: dispatch.value ? { state: dispatch.value.state, updatedAt: dispatch.value.updatedAt, result: dispatch.value.result, asking } : null,
    pullRequests: workPullRequests.map((pullRequest) => ({ url: pullRequestHref(pullRequest.url), text: `Pull request ${pullRequestText(pullRequest)}` })),
    submittedAt: work.submission?.submittedAt ?? null,
    statusLabel: (state) => statusText(state, trackingModeOf(project.value!), WORK_STATE_LABELS),
    causeText: workCauseText,
    comments: commentItems,
    limit: mode === "peek" ? 6 : Number.MAX_SAFE_INTEGER,
  });
  const recorder = work.submission?.kind === "external" ? personLabel(work.submission.ref, memberList) : undefined;
  const note = work.submission?.kind === "external" ? recordNote(commentItems, work.submission.ref) : null;
  const open = work.state !== "done" && work.state !== "cancelled";
  const sponsorMember = memberList.find((member) => member.userId === work.sponsorUserId);
  const requester = dispatch.value ? requesterLabel(dispatch.value.requestedBy, memberList) : null;
  const saveMetadata = (metadata: { labelIds?: string[]; sponsorUserId?: string | null; agentAssignee?: string | null }) => {
    if (!writable || busy) return;
    void run(() => updateWorkItem.mutateAsync({ item: work, input: {
      title: work.title, description: work.description, priority: work.priority, ...metadata,
    } }));
  };
  const assigneeDetails = work.sponsorUserId || work.agentAssignee
    ? <span className="inline-flex min-w-0 items-center gap-2">
      {work.sponsorUserId && (sponsorMember
        ? <><PersonAvatar member={sponsorMember} /><span className="truncate">{memberDisplayName(sponsorMember)}</span></>
        : <><Avatar kind="person" size="sm" initials="?" label="Project member" /><span className="truncate text-muted-foreground">Project member</span></>)}
      {work.agentAssignee && <><Avatar kind="agent" size="sm" label={work.agentAssignee} /><span className="truncate">{work.agentAssignee}</span></>}
    </span>
    : assignedToAgent ? <><Avatar kind="agent" size="sm" label="Agent run" />{assigneeText(dispatch.value?.state, requester)}</>
      : <span className="text-muted-foreground">Unassigned</span>;
  const threadButton = writable && canStartWorkThread(work) && !live &&
    <Button variant="outline" size="sm" disabled={busy} title="A work thread with the project lead, bound to this item" onClick={startThread}>Ask the lead</Button>;
  const editor = <WorkItemEditor work={work} busy={busy} onCancel={() => setEditing(false)}
    onSave={(input) => void run(async () => { await updateWorkItem.mutateAsync({ item: work, input }); setEditing(false); })} />;
  const submissionSection = work.submission && <section className={SECTION}>
    <h3 className={HEADING}>{work.submission.kind === "external" ? "Recorded" : "Submission"}</h3>
    <SubmissionLinks submission={work.submission} sandLink={api.sandLink(work.submission.ref)} recorder={recorder} compact={mode === "peek"} />
    {note && <p className="whitespace-pre-wrap break-words text-sm">{note}</p>}
  </section>;
  const runAction = agentRunAction({ state: work.state, dispatchState: dispatch.value?.state, dispatchKnown, dispatchEnabled: api.dispatchEnabled, writable });

  if (mode === "peek") {
    const tracking = trackingModeOf(project.value);
    const label = (state: WorkItem["state"]) => statusText(state, tracking, WORK_STATE_LABELS);
    const moves = writable ? statusMoves(work.state, tracking) : [];
    const itemThreads = threads.value?.filter((thread) => thread.workItemId === work.id) ?? [];
    const primaryThread = itemThreads[0];
    const threadStatus = primaryThread && <Status state={primaryThread.openRequests.length > 0 ? "needsYou" : primaryThread.state === "archived" ? "settled" : "running"}
      label={primaryThread.openRequests.length > 0 ? "Needs you" : primaryThread.state === "archived" ? "Ended" : "Open"} />;
    return <div className="flex min-h-0 flex-col">
      <header className="sticky top-0 z-10 flex h-11 shrink-0 items-center gap-2 border-b border-border bg-background px-6 text-[13px] text-muted-foreground">
        <span className="font-mono" title={work.id}>{workItemKey(work.id)}</span>
        <span className="flex-1" />
        <a href={routeHash({ page: "item", projectId, itemId })} title="Open full page (Enter)" className="rounded px-1 text-info hover:underline">Open full page</a>
        {closePeek}
      </header>
      <div className="flex min-h-0 flex-col gap-4 overflow-y-auto gutter-stable px-6 py-5">
        {editing ? editor : <div className="flex min-w-0 items-start gap-2">
          <Status state={WORK_STATUS[work.state]} label={WORK_STATE_LABELS[work.state]} glyphOnly />
          <h2 className="min-w-0 flex-1 break-words text-lg leading-6 font-medium">{work.title}</h2>
        </div>}
        {(runAction || threadButton) && !editing && <div className="flex flex-wrap gap-2">
          {runAction && <Button variant={runAction.kind === "cancel" ? "outline" : "default"} disabled={busy} onClick={session(runAction.kind)}>{runAction.kind === "start" ? "Start agent run" : runAction.kind === "resume" ? "Resume agent run" : "Cancel agent run"}</Button>}
          {threadButton}
        </div>}
        {asking && dispatch.value?.sessionId && <WaitingForAnswer api={api} sessionId={dispatch.value.sessionId} requests={dispatch.value.openRequests} who="The person who started the agent run" />}
        {heldHint && <p className="text-xs text-danger">{heldHint}</p>}
        <Problem message={problem ?? dispatch.error} />
        {notice && <p role="status" className="text-xs text-muted-foreground">{notice}</p>}
        <dl className="grid grid-cols-[88px_minmax(0,1fr)] items-center gap-x-3 text-[13px]">
          <dt className="flex h-7 items-center text-muted-foreground">Status</dt>
          <dd className="flex h-7 min-w-0 items-center gap-2">
            {moves.length > 0
              ? <><Status state={WORK_STATUS[work.state]} label={label(work.state)} glyphOnly />
                <select aria-label="Status" value="" disabled={busy} onChange={(event) => { if (event.target.value) moveStatus(event.target.value as StatusAction); }}
                  className="h-7 min-w-0 flex-1 bg-transparent text-[13px] text-foreground">
                  <option value="">{label(work.state)}</option>
                  {moves.map((move) => <option key={move.action} value={move.action}>Change to {move.label}</option>)}
                </select></>
              : <Status state={WORK_STATUS[work.state]} label={label(work.state)} />}
          </dd>
          <dt className="flex h-7 items-center text-muted-foreground">Priority</dt>
          <dd className="flex h-7 items-center gap-2"><Flag className="size-3.5 text-muted-foreground" />{priorityText(work.priority)}</dd>
          <dt className="flex h-7 items-center text-muted-foreground">Assignee</dt>
          <dd className="flex h-7 min-w-0 items-center gap-2 truncate">
            {labelsAvailable && writable && editing ? <>
              <SponsorPicker members={memberList} selectedUserId={work.sponsorUserId ?? null} disabled={busy} onChange={(userId) => saveMetadata({ sponsorUserId: userId })} />
              <AgentAssigneeField value={agentDraft} onChange={setAgentDraft} onCommit={() => {
                const value = agentDraft.trim();
                if (value !== (work.agentAssignee ?? "")) saveMetadata({ agentAssignee: value || null });
              }} disabled={busy} compact />
            </> : assigneeDetails}
          </dd>
          <dt className="flex h-7 items-center text-muted-foreground">Labels</dt>
          <dd className="flex h-7 min-w-0 items-center gap-2 truncate">
            {labelsAvailable && writable && editing
              ? <WorkLabelPicker labels={availableLabels} selectedIds={(work.labels ?? []).map((label) => label.id)} disabled={busy} onChange={(labelIds) => saveMetadata({ labelIds })} />
              : work.labels?.length
                ? work.labels.map((label) => <WorkLabelTag key={label.id} label={label} />)
                : <span className="text-muted-foreground">{labelsResult.data === null ? "Not available" : labelsResult.data === undefined ? "Loading labels…" : "No labels"}</span>}
          </dd>
          <dt className="flex h-7 items-center text-muted-foreground">Repos</dt>
          <dd className="flex h-7 min-w-0 items-center gap-2 truncate" title={repositories.join(", ")}>
            <GitBranch className="size-3 shrink-0 text-muted-foreground" />
            {repositories.length > 0 ? <span className="truncate font-mono text-xs">{repositories.join(", ")}</span> : <span className="truncate text-muted-foreground">Any repo of the project</span>}
          </dd>
          <dt className="flex h-7 items-center text-muted-foreground">Thread</dt>
          <dd className="flex h-7 min-w-0 items-center gap-2">
            {primaryThread ? <><a href={routeHash({ page: "thread", projectId, threadId: primaryThread.id })} className="min-w-0 truncate hover:underline">{primaryThread.title}</a>{threadStatus}</> : <span className="text-muted-foreground">No thread</span>}
          </dd>
        </dl>
        {!editing && <section className="flex flex-col gap-2 border-t border-border pt-4">
          <h3 className="text-xs text-muted-foreground">Brief</h3>
          {work.description.trim() && <Markdown text={work.description} streaming={false} html={false} className="text-sm" />}
          {!work.description.trim() && <p className="text-sm text-muted-foreground">No brief. The brief is what an agent run works from.</p>}
        </section>}
        <section className="flex flex-col gap-1 border-t border-border pt-3 text-[13px]">
          <h3 className="flex h-8 items-center border-b border-border text-xs font-medium">Activity</h3>
          <ol className="flex flex-col">
            {activity.map((row) => <ActivityRowItem key={row.key} row={row} members={memberList} compact />)}
          </ol>
        </section>
        {writable && comments.value && <CommentComposer api={api} projectId={projectId} itemId={itemId} authorId={memberList.find((member) => member.you)?.userId ?? "You"} canComment={comments.value.canComment === true} />}
      </div>
    </div>;
  }

  const itemThreads = threads.value?.filter((thread) => thread.workItemId === work.id) ?? [];
  const primaryThread = itemThreads[0];
  const pageStatus = statusText(work.state, trackingModeOf(project.value), WORK_STATE_LABELS);
  const threadStatus = primaryThread && <Status state={primaryThread.openRequests.length > 0 ? "needsYou" : primaryThread.state === "archived" ? "settled" : "running"}
    label={primaryThread.openRequests.length > 0 ? "Needs you" : primaryThread.state === "archived" ? "Ended" : "Open"} />;
  const dispatchStatusState: StatusState | null = !dispatch.value ? null : asking ? "needsYou" : held ? "failed" : dispatch.value.state === "settled" ? "settled" : "running";
  const dispatchStatusLabel = !dispatch.value ? "" : asking ? "Needs you" : held ? "Failed" : dispatch.value.state === "settled" ? "Ended" : dispatch.value.state === "requested" ? "Starting" : dispatch.value.state === "retry_wait" ? "Waiting to retry" : "Running";
  const dispatchStatus = dispatchStatusState && <Status state={dispatchStatusState} label={dispatchStatusLabel} />;

  return (
    <div className="flex flex-col">
      <ProjectChrome api={api} project={project.value} tab="work" width={projectChrome} back={projectBack}
        onAskLead={writable ? () => { location.hash = routeHash({ page: "new-thread", projectId }); } : undefined}
        onNewWorkItem={writable && onNewWorkItem ? () => onNewWorkItem(projectId, null) : undefined} />
      <PageColumn width="reading" className="flex flex-col px-6 py-5">
        <div className="mb-2 flex items-center gap-1.5 text-xs text-muted-foreground">
          <a href={boardHref} className="inline-flex items-center gap-1 hover:text-foreground hover:underline"><ArrowLeft className="size-3.5" />Work</a>
          <span aria-hidden="true">/</span><span className="font-mono">{workItemKey(work.id)}</span>
        </div>
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <Status state={WORK_STATUS[work.state]} label={pageStatus} glyphOnly />
          <h1 className="min-w-0 flex-1 break-words text-[22px] leading-7 font-medium">{work.title}</h1>
          {open && writable && <Button variant="ghost" size="sm" disabled={busy} onClick={() => setEditing(true)}>Edit</Button>}
          {work.state === "proposed" && writable && <Button variant="outline" size="sm" disabled={busy} onClick={act("promote")}>Promote</Button>}
          {threadButton}
          {runAction && <Button variant={runAction.kind === "cancel" ? "outline" : "default"} disabled={busy} onClick={session(runAction.kind)}>
            {runAction.kind === "start" ? "Start agent run" : runAction.kind === "resume" ? "Resume agent run" : "Cancel agent run"}
          </Button>}
        </div>
        <div className="border-y border-border py-1">
          <dl className="grid grid-cols-[88px_minmax(0,1fr)_88px_minmax(0,1fr)] items-center gap-x-4 text-[13px]">
            <dt className="flex h-7 items-center text-muted-foreground">Status</dt>
            <dd className="flex h-7 min-w-0 items-center"><Status state={WORK_STATUS[work.state]} label={pageStatus} /></dd>
            <dt className="flex h-7 items-center text-muted-foreground">Priority</dt>
            <dd className="flex h-7 min-w-0 items-center gap-2"><Flag className="size-3.5 text-muted-foreground" />{priorityText(work.priority)}</dd>
            <dt className="flex h-7 items-center text-muted-foreground">Assignee</dt>
            <dd className="flex h-7 min-w-0 items-center gap-2 truncate">
              {labelsAvailable && writable && editing ? <>
                <SponsorPicker members={memberList} selectedUserId={work.sponsorUserId ?? null} disabled={busy} onChange={(userId) => saveMetadata({ sponsorUserId: userId })} />
                <AgentAssigneeField value={agentDraft} onChange={setAgentDraft} onCommit={() => {
                  const value = agentDraft.trim();
                  if (value !== (work.agentAssignee ?? "")) saveMetadata({ agentAssignee: value || null });
                }} disabled={busy} compact />
              </> : assigneeDetails}
            </dd>
            <dt className="flex h-7 items-center text-muted-foreground">Labels</dt>
            <dd className="flex h-7 min-w-0 items-center gap-2 truncate">
              {labelsAvailable && writable && editing
                ? <WorkLabelPicker labels={availableLabels} selectedIds={(work.labels ?? []).map((label) => label.id)} disabled={busy} onChange={(labelIds) => saveMetadata({ labelIds })} />
                : work.labels?.length
                  ? work.labels.map((label) => <WorkLabelTag key={label.id} label={label} />)
                  : <span className="text-muted-foreground">{labelsResult.data === null ? "Not available" : labelsResult.data === undefined ? "Loading labels…" : "No labels"}</span>}
            </dd>
            <dt className="flex h-7 items-center text-muted-foreground">Repos</dt>
            <dd className="flex h-7 min-w-0 items-center gap-2 truncate" title={repositories.join(", ")}>
              <GitBranch className="size-3 shrink-0 text-muted-foreground" />
              {repositories.length > 0 ? <span className="truncate font-mono text-xs">{repositories.join(", ")}</span> : <span className="truncate text-muted-foreground">Any repo of the project</span>}
            </dd>
            <dt className="flex h-7 items-center text-muted-foreground">Thread</dt>
            <dd className="flex h-7 min-w-0 items-center gap-2 truncate">
              {primaryThread ? <><a href={routeHash({ page: "thread", projectId, threadId: primaryThread.id })} className="min-w-0 truncate hover:underline">{primaryThread.title}</a>{threadStatus}</> : <span className="text-muted-foreground">No thread</span>}
            </dd>
          </dl>
        </div>
        <section className="flex flex-col gap-2 border-b border-border py-5">
          <h2 className={HEADING}>Brief</h2>
          {editing
            ? editor
            : work.description.trim()
              ? <Markdown text={work.description} streaming={false} html={false} className="text-sm" />
              : <p className="text-sm text-muted-foreground">No description. The description is the brief of a session: add one before you start a session.</p>}
          <Problem message={problem} />
          {writable && !editing && <div className="flex flex-wrap gap-2">
            {work.state === "in_review" && <>
              <Button variant="outline" size="sm" title="Done (on production)" disabled={busy} onClick={act("complete")}>Done</Button>
              <Button variant="ghost" size="sm" disabled={busy} onClick={act("return")}>Return</Button>
            </>}
            {linkedSessions.value && linkedSessions.value.length > 0 && (work.state === "ready" || work.state === "in_work") && work.claimHolder === null &&
              <Button size="sm" variant="outline" disabled={busy} onClick={act("review")}>Move to In review</Button>}
            {open && <Button variant="ghost" size="sm" disabled={busy} onClick={act("cancel")}>Cancel work item</Button>}
          </div>}
        </section>
        {submissionSection}
        <section className="flex flex-col border-b border-border py-5">
          <div className="flex h-8 items-center gap-2 border-b border-border">
            <h2 className={HEADING}>Threads</h2><span className="text-xs text-muted-foreground">{itemThreads.length}</span>
          </div>
          {itemThreads.map((thread) => {
            const waiting = thread.openRequests.length > 0;
            const threadState: StatusState = waiting ? "needsYou" : thread.state === "archived" ? "settled" : "running";
            const result = waiting ? "Needs you" : thread.state === "archived" ? "Ended" : "Open";
            return <a key={thread.id} href={routeHash({ page: "thread", projectId, threadId: thread.id })} className="flex min-h-9 items-center gap-3 border-b border-border text-sm hover:bg-accent/60">
              <Status state={threadState} label={thread.title} glyphOnly />
              <span className="min-w-0 flex-1 truncate">{thread.title}</span>
              <span className="inline-flex items-center gap-1 text-xs text-muted-foreground"><MessageCircle className="size-3" />Work</span>
              <span className="w-24 shrink-0 text-right text-xs text-muted-foreground">{relTime(Date.parse(thread.lastActivityAt))}</span>
              <span className="w-32 shrink-0 text-right"><Status state={threadState} label={result} /></span>
            </a>;
          })}
          {threads.value && itemThreads.length === 0 && <p className="py-2 text-xs text-muted-foreground">No threads yet.</p>}
          {threads.error && <Problem message={threads.error} />}
        </section>
        <section className="flex flex-col border-b border-border py-5">
          <div className="flex h-8 items-center gap-2 border-b border-border">
            <h2 className={HEADING}>Agent runs</h2><span className="text-xs text-muted-foreground">{dispatch.value?.runs.length ?? 0}</span>
          </div>
          <Problem message={dispatch.error} />
          {dispatch.value?.runs.map((run) => {
            const resultState: StatusState = run.endCode === null ? "running" : held ? "failed" : "settled";
            const resultLabel = run.endCode === null ? "Running" : held ? "Failed" : "Ended";
            return <div key={run.try} className="flex min-h-9 items-center gap-3 border-b border-border text-sm">
              <Status state={resultState} label={`Agent run attempt ${run.try}`} glyphOnly />
              <span className="min-w-0 flex-1 truncate">Agent run · Try {run.try}</span>
              {workPullRequests.map((pullRequest) => {
                const url = pullRequestHref(pullRequest.url);
                return url ? <a key={pullRequest.url} href={url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:underline" title={pullRequestText(pullRequest)}><GitPullRequest className="size-3" />#{pullRequest.number}</a> : null;
              })}
              <span className="w-32 shrink-0 text-right"><Status state={resultState} label={resultLabel} /></span>
            </div>;
          })}
          {!dispatch.value && dispatchKnown && <p className="py-2 text-xs text-muted-foreground">No agent runs yet.</p>}
          {!dispatch.value && !dispatchKnown && <p className="py-2 text-xs text-muted-foreground">Agent run status is unavailable.</p>}
        </section>
        {asking && dispatch.value?.sessionId && <WaitingForAnswer api={api} sessionId={dispatch.value.sessionId} requests={dispatch.value.openRequests} who="The person who started the agent run" />}
        {heldHint && <p className="text-xs text-danger">{heldHint}</p>}
        {hasSessionDetails && <details className="group border-y border-border py-2">
          <summary className="flex h-8 cursor-pointer list-none items-center gap-2 text-xs font-medium text-muted-foreground">
            <ChevronRight className="size-3.5 text-faint transition-transform group-open:rotate-90" />Session details
          </summary>
          <div className="flex flex-col gap-2 pb-2">
        <section className="flex flex-col gap-2">
          <div className="flex justify-end">{dispatchStatus}</div>
          <Problem message={dispatch.error} />
          {dispatch.value && <>
            <p className="text-xs text-muted-foreground">{dispatch.value.result ? `Result: ${dispatch.value.result}` : `${dispatch.value.tries} session attempt${dispatch.value.tries === 1 ? "" : "s"}`} · requested by <span>{requesterLabel(dispatch.value.requestedBy, memberList)}</span></p>
            {dispatch.value.nextAt && <p className="text-xs text-muted-foreground">Retry after {new Date(dispatch.value.nextAt).toLocaleString()}.</p>}
            {dispatch.value.runs.length > 0
              ? <ul className="flex flex-col text-xs">
                {dispatch.value.runs.map((run) => <li key={run.try} className="flex flex-wrap items-center gap-2 py-1">
                  <span>Try {run.try}</span><code className="min-w-0 flex-1 truncate text-muted-foreground">{run.sessionId}</code>
                  <span className="text-muted-foreground">{run.endCode ?? "running"}</span>
                  {api.sandLink(run.sessionId) && <a className="underline" href={api.sandLink(run.sessionId)!} target="_blank" rel="noreferrer">Sand console</a>}
                </li>)}
              </ul>
              : <p className="text-xs text-muted-foreground">No session has started yet.</p>}
            {dispatch.value.sessionId && api.sandSessionConfigured
              ? <SandSessionPanel api={api} sessionId={dispatch.value.sessionId} />
              : dispatch.value.sessionId && <p className="text-xs">Session <code>{dispatch.value.sessionId}</code>{api.sandLink(dispatch.value.sessionId) && <> · <a className="underline" href={api.sandLink(dispatch.value.sessionId)!} target="_blank" rel="noreferrer">Open in Sand console</a></>}</p>}
          </>}
          {!dispatch.value && dispatchKnown && <p className="text-xs text-muted-foreground">No session has started yet.</p>}
          {writable && !dispatch.value && dispatchKnown && work.state === "ready" && !api.dispatchEnabled &&
            <p className="text-xs text-muted-foreground">This Orchestra has no Sand connection, so it cannot start a session. The operator sets the Sand connection at the deploy.</p>}
          {writable && work.state === "proposed" && <p className="text-xs text-muted-foreground">A proposed item waits for a person. Promote it to Ready, then start a session.</p>}
        </section>
        <section className={SECTION}>
          <h2 className={HEADING}>Session timeline</h2>
          <ol className="flex flex-col divide-y divide-border">
            {linkedSessions.value?.map((link) => <LinkedSessionRow key={link.sessionId} api={api} projectId={projectId} link={link} />)}
            {linkedSessions.error && <li className="py-1.5 text-xs text-danger">Session links could not be loaded: {linkedSessions.error}</li>}
          </ol>
        </section>
          </div>
        </details>}
        <section className={SECTION}>
          <div className="flex h-8 items-center gap-2 border-b border-border">
            <h2 className={HEADING}>Activity</h2><span className="text-xs text-muted-foreground">{activity.length}</span>
          </div>
          <Problem message={comments.error} />
          <ol className="flex flex-col">
            {activity.map((row) => <ActivityRowItem key={row.key} row={row} members={memberList} />)}
          </ol>
          {activity.length === 0 && <p className="py-2 text-xs text-muted-foreground">No activity yet.</p>}
          {writable && comments.value && <CommentComposer api={api} projectId={projectId} itemId={itemId} authorId={memberList.find((member) => member.you)?.userId ?? "You"} canComment={comments.value.canComment === true} />}
        </section>
      </PageColumn>
    </div>
  );
}


function ActivityRowItem({ row, members, compact = false }: {
  row: ActivityRow;
  members: readonly { userId: string; login: string | null; you: boolean }[];
  compact?: boolean;
}) {
  const author = row.commentAuthor === undefined ? null : personLabel(row.commentAuthor, members);
  return (
    <li className={`flex min-h-8 gap-3 border-b border-border ${author ? "items-start py-2" : "items-center"}`}>
      <div className="min-w-0 flex-1">
        {author
          ? <div className="flex min-w-0 items-start gap-2">
            <Status state={ACTIVITY_STATUS[row.tone]} label={`Comment by ${author.text}`} glyphOnly />
            <div className="min-w-0 flex-1 break-words">
              <p className="text-[13px] font-medium" title={author.full}>{author.text}</p>
              <Markdown text={row.text} streaming={false} html={false} className={compact ? "text-[13px]" : "text-sm"} />
            </div>
          </div>
          : row.href
            ? <a href={row.href} target="_blank" rel="noreferrer" className="hover:underline"><Status state={ACTIVITY_STATUS[row.tone]} label={row.text} /></a>
            : <Status state={ACTIVITY_STATUS[row.tone]} label={row.text} />}
      </div>
      {row.at && <span className="shrink-0 text-xs text-muted-foreground">{relTime(Date.parse(row.at))}</span>}
    </li>
  );
}

function CommentComposer({ api, projectId, itemId, authorId, canComment }: {
  api: OrchestraApi;
  projectId: string;
  itemId: string;
  authorId: string;
  canComment: boolean;
}) {
  const queryClient = useQueryClient();
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [unavailable, setUnavailable] = useState(false);
  const retry = useRef<{ text: string; id: string } | null>(null);
  const sending = useRef(false);
  const queryKey = workCommentsQuery(api, projectId, itemId).queryKey;

  const submit = async () => {
    const commentText = text.trim();
    if (!commentText || sending.current) return;
    const clientCommentId = retry.current?.text === commentText ? retry.current.id : crypto.randomUUID();
    sending.current = true;
    retry.current = { text: commentText, id: clientCommentId };
    setBusy(true);
    setProblem(null);
    const optimistic: WorkComment = {
      id: `pending:${clientCommentId}`, projectId, itemId, author: authorId, sessionId: "", authorKind: "person",
      text: commentText, createdAt: new Date().toISOString(),
    };
    queryClient.setQueryData<WorkCommentList>(queryKey, (current) => current && ({ ...current, items: [...current.items, optimistic] }));
    try {
      const saved = await api.addWorkComment(projectId, itemId, { clientCommentId, text: commentText });
      queryClient.setQueryData<WorkCommentList>(queryKey, (current) => current && ({
        ...current, items: current.items.map((comment) => comment.id === optimistic.id ? saved : comment),
      }));
      retry.current = null;
      setText("");
    } catch (error) {
      queryClient.setQueryData<WorkCommentList>(queryKey, (current) => current && ({
        ...current, items: current.items.filter((comment) => comment.id !== optimistic.id),
      }));
      if (error instanceof ApiFailure && error.status === 404) setUnavailable(true);
      else setProblem(describe(error));
    } finally {
      sending.current = false;
      setBusy(false);
      void queryClient.invalidateQueries({ queryKey });
    }
  };

  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    void submit();
  };
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if ((event.ctrlKey || event.metaKey) && event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      void submit();
    }
  };

  if (!canComment || unavailable) return <p className="text-xs text-muted-foreground">Comments are not available on this server.</p>;
  return (
    <form onSubmit={onSubmit} className="flex flex-col gap-2 pt-2">
      <div className="field-focus rounded-md border border-input bg-field px-2.5 py-2">
        <textarea aria-label="Comment" rows={2} maxLength={4000} value={text} onChange={(event) => setText(event.target.value)} onKeyDown={onKeyDown}
          placeholder="Leave a comment. Markdown works." className="block w-full resize-none bg-transparent text-[13px] leading-5 text-foreground placeholder:text-faint focus-visible:outline-none" />
      </div>
      <Problem message={problem} />
      <div className="flex flex-wrap items-center gap-2">
        <span className="flex-1" />
        <span className="inline-flex items-center gap-1 text-xs text-muted-foreground"><KeyCap>Ctrl</KeyCap>+<KeyCap>Enter</KeyCap> to send</span>
        <Button type="submit" size="sm" disabled={busy || text.trim().length === 0}>{busy ? "Sending…" : "Comment"}</Button>
      </div>
    </form>
  );
}

/** One level of sections: a heading and a thin divider between sections (the parent's `divide-y`), no box in a box. */
const SECTION = "flex flex-col gap-2 py-4";
const HEADING = "type-section-title";

function WorkItemEditor({ work, busy, onSave, onCancel }: {
  work: WorkItem; busy: boolean; onSave: (input: { title: string; description: string; priority: number }) => void; onCancel: () => void;
}) {
  const [title, setTitle] = useState(work.title);
  const [description, setDescription] = useState(work.description);
  const [priority, setPriority] = useState(String(work.priority));
  const priorityValue = Number(priority);
  const valid = title.trim().length > 0 && Number.isInteger(priorityValue) && priorityValue >= -1000 && priorityValue <= 1000;
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (valid) onSave({ title: title.trim(), description, priority: priorityValue });
  };
  return (
    <form onSubmit={submit} className="flex flex-col gap-2">
      <Label htmlFor="work-title">Title</Label>
      <Input id="work-title" autoFocus maxLength={200} value={title} onChange={(event) => setTitle(event.target.value)} />
      <Label htmlFor="work-description">Description (the brief of a session)</Label>
      <Textarea id="work-description" rows={8} maxLength={16 * 1024} value={description} onChange={(event) => setDescription(event.target.value)} />
      <Label htmlFor="work-priority">Priority (-1000 to 1000)</Label>
      <Input id="work-priority" type="number" min={-1000} max={1000} step={1} className="w-32" value={priority} onChange={(event) => setPriority(event.target.value)} />
      <div className="flex gap-2">
        <Button type="submit" size="sm" disabled={busy || !valid}>Save</Button>
        <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={onCancel}>Cancel</Button>
      </div>
    </form>
  );
}

function LinkedSessionRow({ api, projectId, link }: { api: OrchestraApi; projectId: string; link: SessionWorkLink }) {
  const { data: snapshot } = useQuery({ ...sessionSnapshotQuery(api, link.sessionId), enabled: api.sandSessionConfigured, retry: false });
  const session = snapshot?.session;
  return (
    <li className="flex flex-wrap items-center gap-2 py-1.5 text-xs">
      <span>{link.role} · {session ? `Sand ${session.status}` : "Sand status unavailable"}</span>
      <span className="text-muted-foreground">{link.sandboxName} · {relTime(Date.parse(link.linkedAt))}</span>
      {session?.config.model && <span className="text-muted-foreground">{session.config.model}</span>}
      {session?.branch && <span className="font-mono text-muted-foreground">branch {session.branch}</span>}
      {session?.reportedRepos && session.reportedRepos.length > 0 && <span className="text-muted-foreground">reported {session.reportedRepos.join(", ")}</span>}
      <a className="ml-auto underline" href={`#/projects/${encodeURIComponent(projectId)}/sessions/${encodeURIComponent(link.sessionId)}`}>Open in Orchestra</a>
    </li>
  );
}

function SandSessionPanel({ api, sessionId, showRequests = false }: { api: OrchestraApi; sessionId: string; showRequests?: boolean }) {
  const signIn = useQuery(sandSignInQuery(api));
  const token = signIn.data === undefined ? (signIn.isError ? null : undefined) : signIn.data ? "signed-in" : null;
  const [signInError, setSignInError] = useState<string | null>(null);
  const live = useLiveSnapshot(api, sessionId, Boolean(token));
  const snapshot = live.snapshot ?? null;
  const reload = live.resync;
  const error = signInError ?? (signIn.error ? describe(signIn.error) : null) ?? live.error ?? (live.snapshot === null ? "Sand did not return this session." : null);
  if (token === undefined) return <DelayedPending label="Checking Sand sign-in…" />;
  if (!token) return <div className="flex flex-col gap-2"><p className="text-xs text-muted-foreground">Sign in to Sand with your own account to view this live session.</p><Button size="sm" className="w-fit" onClick={() => void api.connectSand().catch((failure) => setSignInError(describe(failure)))}>Sign in to Sand</Button><Problem message={error} /></div>;
  if (error && !snapshot) return <div className="flex flex-col gap-2"><Problem message={error} /><Button size="sm" variant="outline" className="w-fit" onClick={reload}>Reload session</Button></div>;
  if (!snapshot) return <DelayedPending label="Loading Sand session…" />;
  return <div className="flex min-h-0 flex-col gap-2"><p className="text-xs text-muted-foreground">Live Sand session · {snapshot.session.status}</p><LiveSandTranscript key={live.generation} api={api} snapshot={snapshot} onResync={reload} showRequests={showRequests} /></div>;
}

function LastAgentMessage({ store }: { store: SessionStore }) {
  useSyncExternalStore(store.subscribeList, () => store.ids);
  const latest = latestAgentMessage(store.items.values());
  const subscribe = useCallback((changed: () => void) => latest ? store.subscribeItem(latest.id, changed) : () => {}, [store, latest?.id]);
  useSyncExternalStore(subscribe, () => latest ? store.itemVersion(latest.id) : 0);
  return <p className="line-clamp-4 whitespace-pre-wrap break-words text-xs text-muted-foreground">{latest ? store.text(latest.id) : "No agent message yet."}</p>;
}

/** The live transcript of a session of the item: a lead's role prompt shows only the person's request. */
const SESSION_TRANSCRIPT_VIEW: TranscriptView = { userText: (item) => userMessageText(item, sessionPromptText) };

function LiveSandTranscript({ api, snapshot, onResync, showRequests = false }: { api: OrchestraApi; snapshot: SessionSnapshot; onResync: () => void; showRequests?: boolean }) {
  const queryClient = useQueryClient();
  // The snapshot of this generation (a resync makes a new one): the stream keeps the store and the cache current.
  const [store] = useState(() => new SessionStore(snapshot));
  const [showTranscript, setShowTranscript] = useState(false);
  const [requestError, setRequestError] = useState<string | null>(null);
  useSyncExternalStore(store.subscribeMeta, () => store.metaVersion);
  useEffect(() => liveChatApi(api, queryClient).subscribe(snapshot.session.id, store.lastSeq, (event: StreamEvent) => {
    if (event.type === "resync") onResync();
    else store.apply(event);
  }), [api, queryClient, snapshot.session.id, store, onResync]);
  const answerRequest = (requestId: string, decision: RequestDecision) => {
    void api.sandAnswerRequest(snapshot.session.id, requestId, decision).then(
      () => setRequestError(null),
      (failure) => setRequestError(describe(failure)),
    );
  };
  return <div className="flex min-h-0 flex-col gap-2">
    {showRequests && store.requests.map((request) => <RequestCard key={request.id} req={request} onAnswer={(decision) => answerRequest(request.id, decision)} />)}
    {requestError && <Problem message={requestError} />}
    <div className="flex flex-col gap-1">
      <p className="text-xs font-medium">Last agent message</p>
      <LastAgentMessage store={store} />
      <Button type="button" size="sm" variant="ghost" className="-ml-2 w-fit" aria-expanded={showTranscript} aria-controls="live-session-transcript" onClick={() => setShowTranscript((visible) => !visible)}>
        {showTranscript ? "Hide the transcript" : "Show the transcript"}
      </Button>
    </div>
    {showTranscript && <div id="live-session-transcript" className="h-[32rem] min-h-64"><Transcript store={store} view={SESSION_TRANSCRIPT_VIEW} /></div>}
  </div>;
}

