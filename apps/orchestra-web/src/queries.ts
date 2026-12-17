// The queries and mutations of the app: each fetch of the API is here, with its key from query-keys.ts. A page reads
// its data with `useQuery(xQuery(api, ...))`; a link prefetches the same options on hover or focus, so a page that was
// open once (or hovered) shows at once.
import { useCallback, useRef, useState } from "react";
import { queryOptions, useMutation, useQueries, useQuery, useQueryClient, type QueryClient, type UseMutationOptions } from "@tanstack/react-query";
import type { LeadDelegation, LeadSettingsBody, LeadThread, LeadThreadCreateBody, NeedsYouCard, Project, ProjectMemoryList, WorkItem, WorkItemDetail, WorkState, DispatchSettingsBody, Role } from "@orchestra/orchestra-contract";
import type { SessionChatApi } from "@orchestra/ui-session/components/session-chat.tsx";
import type { SessionSnapshot, SessionSummary, StreamEvent } from "@orchestra/client-core/types.ts";
import { describe, type OrchestraApi } from "./api.ts";
import {
  applySessionEvent,
  patchThread,
  readTranscript,
  removeThread,
  upsertThread,
  upsertWorkItem,
  withDelegation,
  withSessionState,
  type TranscriptCache,
} from "./cache.ts";
import { needsYouItemKey } from "./needs-you-model.ts";
import { keys, type ProjectListState } from "./query-keys.ts";

// ---------------------------------------------------------------- queries

export const meQuery = (api: OrchestraApi) => queryOptions({ queryKey: keys.me(), queryFn: () => api.me(), staleTime: 5 * 60_000 });

export const projectsQuery = (api: OrchestraApi, state: ProjectListState = "active") =>
  queryOptions({ queryKey: keys.projects(state), queryFn: () => api.projects(state) });

export const projectQuery = (api: OrchestraApi, projectId: string) =>
  queryOptions({ queryKey: keys.project(projectId), queryFn: () => api.project(projectId) });

export const membersQuery = (api: OrchestraApi, projectId: string) =>
  queryOptions({ queryKey: keys.members(projectId), queryFn: () => api.members(projectId) });

export const reposQuery = (api: OrchestraApi, projectId: string) =>
  queryOptions({ queryKey: keys.repos(projectId), queryFn: () => api.repositories(projectId) });

export const availableReposQuery = (api: OrchestraApi, projectId: string) =>
  queryOptions({ queryKey: keys.availableRepos(projectId), queryFn: () => api.availableRepositories(projectId) });

/** The chats of a project (all of them: the person's own and the shared ones). The sidebar reads it. */
export const threadsQuery = (api: OrchestraApi, projectId: string) =>
  queryOptions({ queryKey: keys.threads(projectId), queryFn: () => api.leadThreads(projectId, "all"), refetchInterval: 30_000 });

/** One chat; while its lead session starts, again every 3 seconds. */
export const threadQuery = (api: OrchestraApi, threadId: string) =>
  queryOptions({
    queryKey: keys.thread(threadId),
    queryFn: () => api.leadThread(threadId),
    refetchInterval: (query) => query.state.data?.state === "starting" ? 3000 : false,
  });

/**
 * The transcript of a chat. The cache holds the items and the cursor; each fetch reads only the items after the
 * cursor and merges them (by ID, in `seq` order), so a cached transcript costs one small request.
 */
export const threadTranscriptQuery = (api: OrchestraApi, threadId: string) =>
  queryOptions({
    queryKey: keys.threadTranscript(threadId),
    queryFn: ({ client, queryKey }) => readTranscript(client.getQueryData<TranscriptCache>(queryKey), (after) => api.leadTranscript(threadId, after)),
  });

/** The transcript of a child session, as `threadTranscriptQuery`. */
export const delegationTranscriptQuery = (api: OrchestraApi, delegationId: string) =>
  queryOptions({
    queryKey: keys.delegationTranscript(delegationId),
    queryFn: ({ client, queryKey }) => readTranscript(client.getQueryData<TranscriptCache>(queryKey), (after) => api.delegationTranscript(delegationId, after)),
  });

export const workBoardQuery = (api: OrchestraApi, projectId: string) =>
  queryOptions({ queryKey: keys.workBoard(projectId), queryFn: () => api.workItems(projectId), refetchInterval: 30_000 });
export const workLabelsQuery = (api: OrchestraApi, projectId: string) =>
  queryOptions({ queryKey: keys.workLabels(projectId), queryFn: () => api.workLabels(projectId) });

/** The sessions (dispatches) of the board's items: the summaries, with no runs and no pull requests. */
export const submissionsQuery = (api: OrchestraApi, projectId: string) =>
  queryOptions({ queryKey: keys.submissions(projectId), queryFn: () => api.dispatches(projectId), refetchInterval: 30_000 });

/** The open and recent dispatches with their runs, open requests and pull requests (the Overview canvases). */
export const dispatchDetailsQuery = (api: OrchestraApi, projectId: string) =>
  queryOptions({ queryKey: keys.dispatchDetails(projectId), queryFn: () => api.dispatchDetails(projectId), refetchInterval: 30_000 });

export const sessionLinksQuery = (api: OrchestraApi, projectId: string) =>
  queryOptions({ queryKey: keys.sessionLinks(projectId), queryFn: () => api.sessionWorkLinks(projectId) });

export const workItemQuery = (api: OrchestraApi, projectId: string, itemId: string) =>
  queryOptions({ queryKey: keys.workItem(projectId, itemId), queryFn: () => api.workItem(projectId, itemId) });

export const workCommentsQuery = (api: OrchestraApi, projectId: string, itemId: string) =>
  queryOptions({ queryKey: keys.workComments(projectId, itemId), queryFn: () => api.workComments(projectId, itemId) });

export const itemDispatchQuery = (api: OrchestraApi, projectId: string, itemId: string) =>
  queryOptions({ queryKey: keys.itemDispatch(projectId, itemId), queryFn: () => api.dispatchForItem(projectId, itemId) });

export const workSessionsQuery = (api: OrchestraApi, projectId: string, itemId: string) =>
  queryOptions({ queryKey: keys.workSessions(projectId, itemId), queryFn: () => api.workSessions(projectId, itemId) });

/** The person's Sand sessions of a project: the sidebar's chat states and the chat header read it. */
export const sessionsQuery = (api: OrchestraApi, projectId: string) =>
  queryOptions({ queryKey: keys.sessions(projectId), queryFn: () => api.projectSessions(projectId), refetchInterval: 30_000 });

/**
 * A Sand session's snapshot. The live stream (`liveChatApi`) writes each event here and starts after its `lastSeq`,
 * so the stream keeps it current: it is never stale and not read again on focus. Sand's resync reads it again.
 */
export const sessionSnapshotQuery = (api: OrchestraApi, sessionId: string) =>
  queryOptions({
    queryKey: keys.session(sessionId),
    queryFn: async (): Promise<SessionSnapshot | null> => (await api.sandSession(sessionId)) ?? null,
    staleTime: Number.POSITIVE_INFINITY,
    refetchOnWindowFocus: false,
  });

/** The newest page of the project memory; "Show older entries" adds pages to the same entry (`loadOlderMemory`). */
export const memoryQuery = (api: OrchestraApi, projectId: string) =>
  queryOptions({ queryKey: keys.memory(projectId), queryFn: () => api.projectMemory(projectId) });

export const projectAgentQuery = (api: OrchestraApi, projectId: string) =>
  queryOptions({ queryKey: keys.projectAgent(projectId), queryFn: () => api.projectAgent(projectId) });

export const leadSettingsQuery = (api: OrchestraApi, projectId: string) =>
  queryOptions({ queryKey: keys.leadSettings(projectId), queryFn: () => api.lead(projectId) });

export const dispatchSettingsQuery = (api: OrchestraApi, projectId: string) =>
  queryOptions({ queryKey: keys.dispatchSettings(projectId), queryFn: () => api.dispatchSettings(projectId) });

export const needsYouQuery = (api: OrchestraApi) =>
  queryOptions({ queryKey: keys.needsYou(), queryFn: () => api.needsYou(), refetchInterval: 30_000 });

/** The Updates of the Inbox (null: the service has no such route yet). */
export const updatesQuery = (api: OrchestraApi) =>
  queryOptions({ queryKey: keys.updates(), queryFn: () => api.updates(), refetchInterval: 60_000 });

export const modelsQuery = (api: OrchestraApi, harness: string) =>
  queryOptions({ queryKey: keys.models(harness), queryFn: () => api.sandModels(harness), staleTime: 10 * 60_000 });

/** Whether the person has a Sand sign-in (not persisted). */
export const sandStatusQuery = (api: OrchestraApi) =>
  queryOptions({ queryKey: keys.sandStatus(), queryFn: () => api.sandAvailable(), staleTime: 5 * 60_000 });

/** Whether the person has a Sand token (true or false: the token stays out of the cache). */
export const sandSignInQuery = (api: OrchestraApi) =>
  queryOptions({ queryKey: keys.sandSignIn(), queryFn: async () => (await api.sandToken()) !== null, staleTime: 5 * 60_000 });

/** The Sand part of the settings page. */
export const sandSettingsStatusQuery = (api: OrchestraApi) =>
  queryOptions({
    queryKey: keys.sandSettings(),
    queryFn: async () => {
      const [silentToken, connected] = await Promise.all([api.silentSandToken(), api.sandAvailable()]);
      return { silent: silentToken !== null, connected, error: null as string | null };
    },
  });

// ---------------------------------------------------------------- live sessions

export interface LiveSnapshot {
  /** The snapshot that the session store starts from (undefined: not loaded yet; null: Sand has no such session). */
  snapshot: SessionSnapshot | null | undefined;
  error: string | null;
  /** A new number after each resync: the store starts again from the new snapshot (use it as a React key). */
  generation: number;
  /** Sand asked for a resync: read the snapshot again, then start a new store. */
  resync: () => void;
}

/**
 * A live Sand session's snapshot from the cache. The stream writes each event into the cache entry, but the session
 * store is made once for each generation: this hook keeps the snapshot of the generation and does not render on each
 * event. A second visit starts from the cached snapshot and the stream sends only the events after its `lastSeq`.
 */
export function useLiveSnapshot(api: OrchestraApi, sessionId: string, enabled = true): LiveSnapshot {
  const qc = useQueryClient();
  const result = useQuery({ ...sessionSnapshotQuery(api, sessionId), enabled, notifyOnChangeProps: ["status", "error"] });
  const [generation, setGeneration] = useState(0);
  const frozen = useRef<{ generation: number; sessionId: string; snapshot: SessionSnapshot | null } | null>(null);
  if (result.data !== undefined && (frozen.current?.generation !== generation || frozen.current.sessionId !== sessionId)) {
    frozen.current = { generation, sessionId, snapshot: result.data };
  }
  const current = frozen.current?.sessionId === sessionId ? frozen.current : null;
  const resync = useCallback(() => {
    void qc.fetchQuery({ ...sessionSnapshotQuery(api, sessionId), staleTime: 0 }).then(
      () => setGeneration((value) => value + 1),
      () => setGeneration((value) => value + 1),
    );
  }, [api, qc, sessionId]);
  return {
    snapshot: current?.snapshot,
    error: result.error && !current ? describe(result.error) : null,
    generation: current?.generation ?? generation,
    resync,
  };
}

// ---------------------------------------------------------------- derived reads

export type NeedsYouItemStatus = WorkState | "checking" | "unknown";

/** The state of the work item of each Needs-you card, from the boards of their projects (the same cache entries). */
export function useNeedsYouItemStates(api: OrchestraApi, cards: readonly NeedsYouCard[] | undefined): Map<string, NeedsYouItemStatus> {
  const projectIds = [...new Set((cards ?? []).map((card) => card.projectId))];
  const boards = useQueries({ queries: projectIds.map((projectId) => workBoardQuery(api, projectId)) });
  const states = new Map<string, NeedsYouItemStatus>();
  for (const card of cards ?? []) {
    const board = boards[projectIds.indexOf(card.projectId)];
    if (!board || (board.data === undefined && !board.isError)) states.set(needsYouItemKey(card), "checking");
    else states.set(needsYouItemKey(card), board.data?.find((item) => item.id === card.itemId)?.state ?? "unknown");
  }
  return states;
}

// ---------------------------------------------------------------- the live stream

/**
 * A live stream event into the cache: the session's snapshot (items, requests, queue, `lastSeq`) and its status in
 * the session lists. The sidebar and the chat header read these entries, so they agree with the open chat.
 */
export function cacheStreamEvent(qc: QueryClient, sessionId: string, event: StreamEvent): void {
  const key = keys.session(sessionId);
  const snapshot = qc.getQueryData<SessionSnapshot | null>(key);
  if (snapshot) {
    const next = applySessionEvent(snapshot, event);
    if (next !== snapshot) qc.setQueryData(key, next);
  }
  const state = event.type === "status" || event.type === "session.changed" ? { id: sessionId, status: event.status, attention: event.attention } : null;
  if (!state) return;
  for (const [listKey, list] of qc.getQueriesData<SessionSummary[]>({ queryKey: keys.allSessions() })) {
    if (!list) continue;
    const next = withSessionState(list, state);
    if (next !== list) qc.setQueryData(listKey, next);
  }
}

/** The chat operations of a live Sand session; the stream's events also go into the cache. */
export function liveChatApi(api: OrchestraApi, qc: QueryClient): SessionChatApi {
  return {
    subscribe: (id, after, onEvent) => api.subscribeSand(id, after, (event) => {
      cacheStreamEvent(qc, id, event);
      onEvent(event);
    }),
    markRead: (id) => api.sandMarkRead(id),
    sendPrompt: (id, text, intent) => api.sandSendPrompt(id, text, intent),
    cancelPrompt: (id, promptId) => api.sandCancelPrompt(id, promptId),
    configure: (id, settings) => api.sandConfigure(id, settings),
    setApprovalMode: (id, approvalMode) => api.sandSetApprovalMode(id, approvalMode),
    retryPrompt: (id, promptId, model) => api.sandRetryPrompt(id, promptId, model),
    // The request card goes when the stream closes the request, that is when the server took the answer.
    answerRequest: (id, requestId, decision) => api.sandAnswerRequest(id, requestId, decision),
  };
}

// ---------------------------------------------------------------- prefetch (hover, focus, j/k)

/** The data of a chat page, before the click. */
export function prefetchChat(qc: QueryClient, api: OrchestraApi, thread: LeadThread, personId: string): void {
  void qc.prefetchQuery(threadQuery(api, thread.id));
  void qc.prefetchQuery(projectQuery(api, thread.projectId));
  if (thread.ownerUserId !== personId) {
    void qc.prefetchQuery(threadTranscriptQuery(api, thread.id));
    return;
  }
  void qc.prefetchQuery(leadSettingsQuery(api, thread.projectId));
  const sandReady = qc.getQueryData<boolean>(keys.sandStatus());
  if (!sandReady || !thread.sessionId) return;
  const sessionId = thread.sessionId;
  void qc.prefetchQuery(sessionsQuery(api, thread.projectId)).then(() => {
    const sessions = qc.getQueryData<SessionSummary[]>(keys.sessions(thread.projectId));
    if (sessions?.some((session) => session.id === sessionId)) void qc.prefetchQuery(sessionSnapshotQuery(api, sessionId));
  });
}

/** The data and the code of a project board. */
export function prefetchBoard(qc: QueryClient, api: OrchestraApi, projectId: string): void {
  void import("./work-board.tsx");
  void qc.prefetchQuery(projectQuery(api, projectId));
  void qc.prefetchQuery(workBoardQuery(api, projectId));
  void qc.prefetchQuery(submissionsQuery(api, projectId));
  void qc.prefetchQuery(needsYouQuery(api));
}

/** The data of a work item (its peek or page). */
export function prefetchWorkItem(qc: QueryClient, api: OrchestraApi, projectId: string, itemId: string): void {
  void qc.prefetchQuery(workItemQuery(api, projectId, itemId));
  void qc.prefetchQuery(itemDispatchQuery(api, projectId, itemId));
}

// ---------------------------------------------------------------- chat mutations

/** A new chat: it goes into its project's chat list and the chat cache at once; the page opens it. */
export function useCreateThread(api: OrchestraApi) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ projectId, input }: { projectId: string; input: LeadThreadCreateBody }) => api.createLeadThread(projectId, input),
    onSuccess: (thread) => {
      qc.setQueryData(keys.thread(thread.id), thread);
      qc.setQueryData<LeadThread[]>(keys.threads(thread.projectId), (list) => list ? upsertThread(list, thread) : list);
    },
    onSettled: (_thread, _error, { projectId }) => qc.invalidateQueries({ queryKey: keys.threads(projectId) }),
  });
}

interface ThreadSnapshot { detail: LeadThread | undefined; list: LeadThread[] | undefined }

/** Changes one chat in the cache (its record and its project's list) and returns what was there, for a rollback. */
async function changeThread(qc: QueryClient, thread: Pick<LeadThread, "id" | "projectId">, patch: Partial<LeadThread> | "remove"): Promise<ThreadSnapshot> {
  await Promise.all([qc.cancelQueries({ queryKey: keys.thread(thread.id) }), qc.cancelQueries({ queryKey: keys.threads(thread.projectId) })]);
  const detail = qc.getQueryData<LeadThread>(keys.thread(thread.id));
  const list = qc.getQueryData<LeadThread[]>(keys.threads(thread.projectId));
  if (patch === "remove") {
    if (list) qc.setQueryData(keys.threads(thread.projectId), removeThread(list, thread.id));
  } else {
    if (detail) qc.setQueryData(keys.thread(thread.id), { ...detail, ...patch });
    if (list) qc.setQueryData(keys.threads(thread.projectId), patchThread(list, thread.id, patch));
  }
  return { detail, list };
}

function restoreThread(qc: QueryClient, thread: Pick<LeadThread, "id" | "projectId">, saved: ThreadSnapshot | undefined): void {
  if (!saved) return;
  if (saved.detail) qc.setQueryData(keys.thread(thread.id), saved.detail);
  if (saved.list) qc.setQueryData(keys.threads(thread.projectId), saved.list);
}

function putThread(qc: QueryClient, thread: LeadThread): void {
  qc.setQueryData(keys.thread(thread.id), thread);
  qc.setQueryData<LeadThread[]>(keys.threads(thread.projectId), (list) => list ? patchThread(list, thread.id, thread) : list);
}

function settleThread(qc: QueryClient, thread: Pick<LeadThread, "id" | "projectId">): Promise<void> {
  return Promise.all([
    qc.invalidateQueries({ queryKey: keys.thread(thread.id) }),
    qc.invalidateQueries({ queryKey: keys.threads(thread.projectId) }),
  ]).then(() => {});
}

/** Rename a chat: the header and the sidebar show the new title at once, and the old one again on an error. */
export function useRenameThread(api: OrchestraApi) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ thread, title }: { thread: LeadThread; title: string }) => api.renameLeadThread(thread.id, title),
    onMutate: ({ thread, title }) => changeThread(qc, thread, { title }),
    onError: (_error, { thread }, saved) => restoreThread(qc, thread, saved),
    onSuccess: (thread) => putThread(qc, thread),
    onSettled: (_answer, _error, { thread }) => settleThread(qc, thread),
  });
}

/** Share a chat with the project, or make it private again; rolled back on an error. */
export function useThreadVisibility(api: OrchestraApi) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ thread, visibility }: { thread: LeadThread; visibility: LeadThread["visibility"] }) => api.setLeadThreadVisibility(thread.id, { visibility }),
    onMutate: ({ thread, visibility }) => changeThread(qc, thread, { visibility }),
    onError: (_error, { thread }, saved) => restoreThread(qc, thread, saved),
    onSuccess: (thread) => putThread(qc, thread),
    onSettled: (_answer, _error, { thread }) => settleThread(qc, thread),
  });
}

/** Archive a chat (after its Undo time): it leaves the list at once and comes back on an error. */
export function useArchiveThread(api: OrchestraApi) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (thread: Pick<LeadThread, "id" | "projectId">) => api.archiveLeadThread(thread.id),
    onMutate: (thread) => changeThread(qc, thread, "remove"),
    onError: (_error, thread, saved) => restoreThread(qc, thread, saved),
    onSuccess: (thread) => qc.setQueryData(keys.thread(thread.id), thread),
    onSettled: (_answer, _error, thread) => settleThread(qc, thread),
  });
}

export type DelegationAction = "approve" | "reject" | "stop";

/**
 * Approve, reject or stop a child session. Not optimistic: the step changes (and its buttons go) only when the
 * server took the action; on a refusal the step stays as it was, with the error.
 */
export function useDelegationAction(api: OrchestraApi, thread: Pick<LeadThread, "id" | "projectId">) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, action }: { id: string; action: DelegationAction }) =>
      action === "approve" ? api.approveLeadDelegation(id) : action === "reject" ? api.rejectLeadDelegation(id) : api.stopLeadDelegation(id),
    onSuccess: (delegation: LeadDelegation) => {
      const detail = qc.getQueryData<LeadThread>(keys.thread(thread.id));
      if (detail) putThread(qc, withDelegation(detail, delegation));
    },
    onSettled: () => settleThread(qc, thread),
  });
}

/** The person's lead settings of a project. */
export function useSaveLeadSettings(api: OrchestraApi, projectId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (settings: LeadSettingsBody) => api.saveLeadSettings(projectId, settings),
    onSuccess: (lead) => qc.setQueryData(keys.leadSettings(projectId), lead),
    onError: () => qc.invalidateQueries({ queryKey: keys.leadSettings(projectId) }),
  });
}

/** Choose (an agent ID) or remove (null) the team agent of a project. */
export function useSetProjectAgent(api: OrchestraApi, projectId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (agentId: string | null) => (agentId ? api.setProjectAgent(projectId, agentId) : api.removeProjectAgent(projectId)),
    onSuccess: (state) => qc.setQueryData(keys.projectAgent(projectId), state),
    onError: () => qc.invalidateQueries({ queryKey: keys.projectAgent(projectId) }),
  });
}

// ---------------------------------------------------------------- work mutations

export type WorkAction = "promote" | "complete" | "return" | "cancel" | "review";

/** The column that an action moves an item to, when the client knows it before the answer (else null). */
export function optimisticWorkState(action: WorkAction): WorkState | null {
  return action === "promote" ? "ready" : action === "complete" ? "done" : action === "cancel" ? "cancelled" : null;
}

function workActionCall(api: Pick<OrchestraApi, "promoteWorkItem" | "completeWorkItem" | "returnWorkItem" | "cancelWorkItem" | "reviewSessionWork">, projectId: string, action: WorkAction, item: Pick<WorkItem, "id" | "version">): Promise<WorkItem> {
  switch (action) {
    case "promote": return api.promoteWorkItem(projectId, item.id, item.version);
    case "complete": return api.completeWorkItem(projectId, item.id, item.version);
    case "return": return api.returnWorkItem(projectId, item.id, item.version);
    case "cancel": return api.cancelWorkItem(projectId, item.id, item.version);
    case "review": return api.reviewSessionWork(projectId, item.id, item.version);
  }
}

export interface WorkSnapshot { board: WorkItem[] | undefined; detail: WorkItemDetail | undefined }

/** Changes one work item in the board and its detail; returns what was there, for a rollback. */
export async function changeWorkItem(qc: QueryClient, projectId: string, itemId: string, change: (item: WorkItem) => WorkItem): Promise<WorkSnapshot> {
  await Promise.all([qc.cancelQueries({ queryKey: keys.workBoard(projectId) }), qc.cancelQueries({ queryKey: keys.workItem(projectId, itemId) })]);
  const board = qc.getQueryData<WorkItem[]>(keys.workBoard(projectId));
  const detail = qc.getQueryData<WorkItemDetail>(keys.workItem(projectId, itemId));
  if (board) qc.setQueryData(keys.workBoard(projectId), board.map((item) => item.id === itemId ? change(item) : item));
  if (detail) qc.setQueryData(keys.workItem(projectId, itemId), { ...detail, ...change(detail) });
  return { board, detail };
}

export function restoreWorkItem(qc: QueryClient, projectId: string, itemId: string, saved: WorkSnapshot | undefined): void {
  if (!saved) return;
  if (saved.board) qc.setQueryData(keys.workBoard(projectId), saved.board);
  if (saved.detail) qc.setQueryData(keys.workItem(projectId, itemId), saved.detail);
}

/** The server's record of an item into the board and its detail. */
export function putWorkItem(qc: QueryClient, projectId: string, item: WorkItem): void {
  qc.setQueryData<WorkItem[]>(keys.workBoard(projectId), (board) => board ? upsertWorkItem(board, item) : board);
  qc.setQueryData<WorkItemDetail>(keys.workItem(projectId, item.id), (detail) => detail ? { ...detail, ...item } : detail);
}

/** The board, the items and Needs you read again (the order, the dispatches, the cards). */
export function settleWork(qc: QueryClient, projectId: string): Promise<void> {
  return Promise.all([
    qc.invalidateQueries({ queryKey: keys.workAll(projectId) }),
    qc.invalidateQueries({ queryKey: keys.needsYou() }),
  ]).then(() => {});
}

/**
 * Move a work item: promote, done, return, cancel, or "move to In review". Promote, done and cancel move the card at
 * once and move it back on an error (a version conflict, a refusal); the answer is the item's new record.
 */
export function useWorkAction(api: OrchestraApi, projectId: string) {
  return useMutation(workActionMutation(useQueryClient(), api, projectId));
}

/** The options of `useWorkAction`, without React (test/queries.test.ts runs them with a `MutationObserver`). */
export function workActionMutation(
  qc: QueryClient,
  api: Pick<OrchestraApi, "promoteWorkItem" | "completeWorkItem" | "returnWorkItem" | "cancelWorkItem" | "reviewSessionWork">,
  projectId: string,
): UseMutationOptions<WorkItem, Error, WorkActionInput, WorkSnapshot | undefined> {
  return {
    mutationFn: ({ action, item }) => workActionCall(api, projectId, action, item),
    onMutate: async ({ action, item }) => {
      const state = optimisticWorkState(action);
      return state ? changeWorkItem(qc, projectId, item.id, (current) => ({ ...current, state })) : undefined;
    },
    onError: (_error, { item }, saved) => restoreWorkItem(qc, projectId, item.id, saved),
    onSuccess: (item) => putWorkItem(qc, projectId, item),
    onSettled: () => settleWork(qc, projectId),
  };
}

export interface WorkActionInput { action: WorkAction; item: Pick<WorkItem, "id" | "version"> }

/** Edit an item's title, brief and priority: the card shows the new text at once, the old one again on an error. */
export function useUpdateWorkItem(api: OrchestraApi, projectId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ item, input }: { item: Pick<WorkItem, "id" | "version">; input: {
      title: string; description: string; priority: number; labelIds?: string[]; sponsorUserId?: string | null; agentAssignee?: string | null;
    } }) => api.updateWorkItem(projectId, item.id, { expectedVersion: item.version, ...input }),
    onMutate: ({ item, input }) => {
      const { labelIds: _labelIds, ...optimistic } = input;
      return changeWorkItem(qc, projectId, item.id, (current) => ({ ...current, ...optimistic }));
    },
    onSuccess: (item) => putWorkItem(qc, projectId, item),
    onSettled: () => settleWork(qc, projectId),
  });
}

/** A new work item in Proposed or Ready: the answer goes into the board. */
export function useCreateWorkItem(api: OrchestraApi, projectId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ title, state }: { title: string; state: "proposed" | "ready" }) => api.createWorkItem(projectId, title, state),
    onSuccess: (item) => putWorkItem(qc, projectId, item),
    onSettled: () => settleWork(qc, projectId),
  });
}

/**
 * The New work item dialog: a new item in any project the person may write to (with its brief and priority), and with
 * `startRun` an agent run on it at once. The item goes into its board; a failed start leaves the item (the error says so).
 */
export function useNewWorkItem(api: OrchestraApi) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ projectId, input, startRun }: {
      projectId: string;
      input: { title: string; description: string; priority: number; state: "proposed" | "ready"; labelIds?: string[]; sponsorUserId?: string | null; agentAssignee?: string | null };
      startRun: boolean;
    }) => {
      const item = await api.createWorkItem(projectId, input.title, input.state, input.description, input.priority, {
        ...(input.labelIds === undefined ? {} : { labelIds: input.labelIds }),
        ...(input.sponsorUserId === undefined ? {} : { sponsorUserId: input.sponsorUserId }),
        ...(input.agentAssignee === undefined ? {} : { agentAssignee: input.agentAssignee }),
      });
      putWorkItem(qc, projectId, item);
      if (startRun) {
        try {
          qc.setQueryData(keys.itemDispatch(projectId, item.id), await api.startDispatch(projectId, item.id));
        } catch (error) {
          throw new Error(`The work item was created, but the agent run did not start: ${describe(error)}`);
        }
      }
      return item;
    },
    onSettled: (_item, _error, { projectId }) => settleWork(qc, projectId),
  });
}

export type DispatchAction = "start" | "resume" | "cancel";

/** Start, resume or cancel the session of a ready item. The answer comes with the next read of the board. */
export function useDispatchAction(api: OrchestraApi, projectId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ action, itemId }: { action: DispatchAction; itemId: string }) =>
      action === "start" ? api.startDispatch(projectId, itemId) : action === "resume" ? api.resumeDispatch(projectId, itemId) : api.cancelDispatch(projectId, itemId),
    onSuccess: (dispatch, { itemId }) => qc.setQueryData(keys.itemDispatch(projectId, itemId), dispatch),
    onSettled: () => settleWork(qc, projectId),
  });
}

/** Submit a held session's work for review (a Needs-you card). The card goes when the server took it. */
export function useSubmitHeld(api: OrchestraApi) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (card: { projectId: string; itemId: string; version: number }) => api.submitHeldDispatch(card.projectId, card.itemId, card.version),
    onSuccess: (item) => putWorkItem(qc, item.projectId, item),
    onSettled: (_item, _error, card) => settleWork(qc, card.projectId),
  });
}

// ---------------------------------------------------------------- project mutations

export function useCreateProject(api: OrchestraApi) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ name, key }: { name: string; key?: string }) => api.createProject(name, key),
    onSuccess: (project) => qc.setQueryData(keys.project(project.id), project),
    onSettled: () => qc.invalidateQueries({ queryKey: keys.allProjects() }),
  });
}

/** Rename a project: the header and the sidebar show the new name at once, the old one again on an error. */
export function useRenameProject(api: OrchestraApi, projectId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (name: string) => api.rename(projectId, name),
    onMutate: async (name) => {
      await Promise.all([qc.cancelQueries({ queryKey: keys.project(projectId) }), qc.cancelQueries({ queryKey: keys.allProjects() })]);
      const detail = qc.getQueryData<Project>(keys.project(projectId));
      const lists = qc.getQueriesData<Project[]>({ queryKey: keys.allProjects() });
      if (detail) qc.setQueryData(keys.project(projectId), { ...detail, name });
      for (const [key, list] of lists) if (list) qc.setQueryData(key, list.map((project) => project.id === projectId ? { ...project, name } : project));
      return { detail, lists };
    },
    onError: (_error, _name, saved) => {
      if (saved?.detail) qc.setQueryData(keys.project(projectId), saved.detail);
      for (const [key, list] of saved?.lists ?? []) qc.setQueryData(key, list);
    },
    onSuccess: (project) => qc.setQueryData(keys.project(projectId), project),
    onSettled: () => Promise.all([qc.invalidateQueries({ queryKey: keys.projectAll(projectId) }), qc.invalidateQueries({ queryKey: keys.allProjects() })]),
  });
}

export type ProjectChange =
  | { kind: "archive" }
  | { kind: "set-member"; ref: string; role: Role }
  | { kind: "remove-member"; ref: string }
  | { kind: "add-repo"; repo: string; baseBranch?: string }
  | { kind: "remove-repo"; repo: string }
  | { kind: "dispatch-settings"; settings: DispatchSettingsBody };

/** The other project settings: archive, members, repositories, session settings. Each reads its lists again. */
export function useProjectChange(api: OrchestraApi, projectId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (change: ProjectChange): Promise<unknown> => {
      switch (change.kind) {
        case "archive": return api.archive(projectId);
        case "set-member": return api.setMember(projectId, change.ref, change.role);
        case "remove-member": return api.removeMember(projectId, change.ref);
        case "add-repo": return api.addRepository(projectId, change.repo, change.baseBranch);
        case "remove-repo": return api.removeRepository(projectId, change.repo);
        case "dispatch-settings": return api.saveDispatchSettings(projectId, change.settings);
      }
    },
    onSuccess: (answer, change) => {
      if (change.kind === "dispatch-settings") qc.setQueryData(keys.dispatchSettings(projectId), answer);
      if (change.kind === "archive") qc.setQueryData(keys.project(projectId), answer);
    },
    onSettled: (_answer, _error, change) => {
      if (change.kind === "dispatch-settings") return qc.invalidateQueries({ queryKey: keys.dispatchSettings(projectId) });
      return Promise.all([qc.invalidateQueries({ queryKey: keys.projectAll(projectId) }), qc.invalidateQueries({ queryKey: keys.allProjects() })]);
    },
  });
}

/** The next older page of the project memory, added to the cached entries. */
export async function loadOlderMemory(qc: QueryClient, api: OrchestraApi, projectId: string, before: string): Promise<void> {
  const page = await api.projectMemory(projectId, before);
  qc.setQueryData<ProjectMemoryList>(keys.memory(projectId), (current) => {
    const items = current?.items ?? [];
    const seen = new Set(items.map((entry) => entry.id));
    return { items: [...items, ...page.items.filter((entry) => !seen.has(entry.id))], next: page.next };
  });
}

/** Reads a chat's whole transcript into the cache (the read after the cursor) and gives its items. */
export async function catchUpTranscript(qc: QueryClient, api: OrchestraApi, threadId: string): Promise<TranscriptCache> {
  return qc.fetchQuery({ ...threadTranscriptQuery(api, threadId), staleTime: 0 });
}
