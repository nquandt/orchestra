// The pure parts of the query cache: how a transcript page merges into the cached items, how a live stream event
// changes a cached Sand session, how a changed record goes into a list, and which queries may be kept in IndexedDB.
// No React and no fetch: test/cache.test.ts.
import type { LeadDelegation, LeadThread, LeadTranscript, LeadTranscriptItem, WorkItem, WorkState } from "@orchestra/orchestra-contract";
import type { SessionSnapshot, SessionSummary, StreamEvent } from "@orchestra/client-core/types.ts";
import { PERSISTED_RESOURCES } from "./query-keys.ts";

/** A transcript as the cache keeps it: all items read so far, in `seq` order, and the `after` of the next read. */
export interface TranscriptCache {
  items: LeadTranscriptItem[];
  /** The `after` of the next read: only the items after it come. */
  cursor: number;
  /** The server has more items after `cursor`. */
  hasMore: boolean;
}

/** Items by ID, in `seq` order: an item that comes again replaces the one before. No new items: the same array. */
export function mergeTranscriptItems(current: readonly LeadTranscriptItem[], incoming: readonly LeadTranscriptItem[]): LeadTranscriptItem[] {
  if (incoming.length === 0) return current as LeadTranscriptItem[];
  const byId = new Map(current.map((item) => [item.id, item]));
  for (const item of incoming) byId.set(item.id, item);
  return [...byId.values()].sort((a, b) => a.seq - b.seq);
}

/** A page of a transcript on top of the cached one (none: the first page). The cursor never goes back. */
export function mergeTranscript(current: TranscriptCache | undefined, page: LeadTranscript): TranscriptCache {
  const last = page.items.at(-1)?.seq ?? 0;
  return {
    items: mergeTranscriptItems(current?.items ?? [], page.items),
    cursor: Math.max(current?.cursor ?? 0, page.nextAfter, last),
    hasMore: page.hasMore,
  };
}

/** The most pages that one read of a transcript takes (100 items each). */
export const TRANSCRIPT_PAGE_LIMIT = 50;

/**
 * Reads the pages after the cached cursor until the server has no more (at most `pageLimit`). A cached transcript
 * reads only what is new: one request when nothing changed.
 */
export async function readTranscript(
  current: TranscriptCache | undefined,
  page: (after: number) => Promise<LeadTranscript>,
  pageLimit = TRANSCRIPT_PAGE_LIMIT,
): Promise<TranscriptCache> {
  let next = current;
  for (let read = 0; read < pageLimit; read += 1) {
    const before = next?.cursor ?? 0;
    next = mergeTranscript(next, await page(before));
    if (!next.hasMore || next.cursor <= before) break;
  }
  return next!;
}

/**
 * A live stream event on top of a cached Sand session, as the session store (client-core store.ts) applies it. A
 * draft and a resync change nothing; a durable event that is not newer than `lastSeq` (a repeat after a reconnect)
 * changes nothing. No change: the same object, so the cache does not notify.
 */
export function applySessionEvent(snapshot: SessionSnapshot, event: StreamEvent): SessionSnapshot {
  if (event.type === "draft" || event.type === "resync") return snapshot;
  if (event.type === "status") {
    if (event.status === snapshot.session.status && event.attention === snapshot.session.attention) return snapshot;
    return { ...snapshot, session: { ...snapshot.session, status: event.status, attention: event.attention } };
  }
  if (event.seq <= snapshot.lastSeq) return snapshot;
  const next: SessionSnapshot = { ...snapshot, lastSeq: event.seq };
  switch (event.type) {
    case "item.upsert": {
      const index = snapshot.items.findIndex((item) => item.id === event.item.id);
      next.items = index < 0 ? [...snapshot.items, event.item] : snapshot.items.map((item, at) => at === index ? event.item : item);
      break;
    }
    case "request.opened":
      next.requests = [...snapshot.requests.filter((request) => request.id !== event.request.id), event.request];
      break;
    case "request.closed":
      next.requests = snapshot.requests.filter((request) => request.id !== event.requestId);
      break;
    case "session.changed":
      next.session = { ...snapshot.session, status: event.status, attention: event.attention, ...(event.backend ? { backend: event.backend } : {}) };
      break;
    case "turn.completed":
      next.queue = event.queue;
      break;
    case "queue.changed":
      next.queue = event.queue;
      if (event.queue.length > 0) next.failure = null;
      break;
    case "config":
      next.session = { ...snapshot.session, config: { ...snapshot.session.config, ...event.config } };
      break;
    case "failure":
      next.failure = event.failure;
      next.queue = event.queue;
      break;
    case "usage":
      next.usage = event.usage;
      break;
  }
  return next;
}

/** The session list with the new status and attention of one session (the sidebar and the chat header read it). */
export function withSessionState(list: readonly SessionSummary[], session: Pick<SessionSummary, "id" | "status" | "attention">): SessionSummary[] {
  const index = list.findIndex((candidate) => candidate.id === session.id);
  const current = list[index];
  if (!current || (current.status === session.status && current.attention === session.attention)) return list as SessionSummary[];
  return list.map((candidate, at) => at === index ? { ...candidate, status: session.status, attention: session.attention } : candidate);
}

/** A chat list with one chat changed (none in the list: the same list). */
export function patchThread(list: readonly LeadThread[], threadId: string, patch: Partial<LeadThread>): LeadThread[] {
  if (!list.some((thread) => thread.id === threadId)) return list as LeadThread[];
  return list.map((thread) => thread.id === threadId ? { ...thread, ...patch } : thread);
}

/** A chat into its list: it replaces the one with its ID, or comes first. */
export function upsertThread(list: readonly LeadThread[], thread: LeadThread): LeadThread[] {
  return list.some((candidate) => candidate.id === thread.id)
    ? list.map((candidate) => candidate.id === thread.id ? thread : candidate)
    : [thread, ...list];
}

/** A chat out of its list (archived). */
export function removeThread(list: readonly LeadThread[], threadId: string): LeadThread[] {
  return list.filter((thread) => thread.id !== threadId);
}

/** The chat with one child session's new record (approve, reject, stop). */
export function withDelegation(thread: LeadThread, delegation: LeadDelegation): LeadThread {
  return { ...thread, children: thread.children.map((child) => child.id === delegation.id ? { ...child, ...delegation } : child) };
}

/** The board with one item moved to another column, before the server answers. */
export function moveWorkItem(list: readonly WorkItem[], itemId: string, state: WorkState): WorkItem[] {
  return list.map((item) => item.id === itemId ? { ...item, state } : item);
}

/** A work item (the server's answer) into the board: it replaces the one with its ID, or comes last. */
export function upsertWorkItem(list: readonly WorkItem[], item: WorkItem): WorkItem[] {
  return list.some((candidate) => candidate.id === item.id)
    ? list.map((candidate) => candidate.id === item.id ? { ...candidate, ...item } : candidate)
    : [...list, item];
}

// Property names that hold a secret. Compared in lower case without "_" and "-": "access_token" is "accesstoken".
// Not "tokens": a session's usage counts tokens ("inputTokens"), and that is not a secret.
const SECRET_NAMES = new Set([
  "token",
  "accesstoken",
  "refreshtoken",
  "idtoken",
  "bearer",
  "authorization",
  "secret",
  "clientsecret",
  "password",
  "apikey",
  "cookie",
  "sastoken",
  "connectionstring",
  "credential",
  "credentials",
]);
const JWT = /^eyJ[\w-]+\.eyJ[\w-]+\.[\w-]*$/;
const BEARER = /^bearer\s/i;

/** True when the value has a secret: a property with a secret's name, a JWT or a bearer header value. */
export function hasSecret(value: unknown, depth = 12): boolean {
  if (depth < 0) return true; // Too deep to check: do not keep it.
  if (typeof value === "string") return JWT.test(value) || BEARER.test(value);
  if (value === null || typeof value !== "object") return false;
  if (Array.isArray(value)) return value.some((item) => hasSecret(item, depth - 1));
  for (const [name, child] of Object.entries(value as Record<string, unknown>)) {
    if (SECRET_NAMES.has(name.toLowerCase().replace(/[_-]/g, "")) && child !== null && child !== undefined && child !== "") return true;
    if (hasSecret(child, depth - 1)) return true;
  }
  return false;
}

/** What the persistence filter reads of a query (a TanStack `Query` has these). */
export interface PersistCandidate {
  queryKey: readonly unknown[];
  state: { status: string; data: unknown };
}

/**
 * Which queries go to IndexedDB (`shouldDehydrateQuery`): only a successful answer of a known resource, and nothing
 * that holds a secret or a token. A token never is query data (api.ts sends it as a header); this filter makes sure.
 */
export function shouldPersistQuery(query: PersistCandidate): boolean {
  if (query.state.status !== "success") return false;
  const resource = query.queryKey[0];
  if (typeof resource !== "string" || !PERSISTED_RESOURCES.has(resource)) return false;
  return !hasSecret(query.state.data);
}
