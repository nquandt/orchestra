// The Inbox list: the Needs you cards and the Updates as one kind of entry, the tabs, the order and the keys. Updates
// are grouped by subject (a work item, or the lead thread of a child): one entry per subject with its history.
import type { InboxNotifyKind, InboxUpdate, NeedsYouCard, SessionPullRequest } from "@orchestra/orchestra-contract";
import type { Tone } from "@orchestra/ui-session/components/ui/badge.tsx";
import { cardNotified, failedRunUpdates, needsYouCardKey, needsYouItemIsTerminal, needsYouItemKey } from "./needs-you-model.ts";
import { heldReasonText, requestKindText } from "./requests.tsx";
import type { Route } from "./route.ts";

export type InboxTab = "needs" | "updates" | "all";
export const INBOX_TABS: readonly { id: InboxTab; label: string }[] = [
  { id: "needs", label: "Needs you" },
  { id: "updates", label: "Updates" },
  { id: "all", label: "All" },
];

interface EntryBase {
  /** Unique in the Inbox: the key of the dismiss and the snooze. */
  key: string;
  /** The kind, in words ("Question", "Run failed"). */
  kind: string;
  /** One to two characters in the kind mark. */
  mark: string;
  tone: Tone;
  projectId: string;
  /** The work item of the entry; null for the lead of a quick thread (it has no work item). */
  itemId: string | null;
  /** The lead thread of the entry, or null. */
  threadId: string | null;
  title: string;
  /** One line under the title. */
  line: string;
  /** The time of the entry (ms). */
  at: number;
  /** The pull requests of the entry and its history, each once. */
  pullRequests: SessionPullRequest[];
  /** The subject (`entrySubject`): the work item, or the lead thread of a child or a lead question. */
  subject: string;
  /** The update events of the subject, newest first (empty for a card alone). */
  history: InboxEvent[];
  /** How many events of the history are not the entry's own (the small count on the row). */
  earlier: number;
  /** The keys that Done and Snooze write: the card, the update, or the subject at its newest event. */
  markKeys: string[];
}
export type InboxEntry =
  | EntryBase & { group: "needs"; card: NeedsYouCard }
  | EntryBase & { group: "update"; update: InboxUpdate };

/** One event in the history of a subject: its kind and a line without its pull requests (the preview lists those once). */
export interface InboxEvent {
  key: string;
  kind: string;
  tone: Tone;
  title: string;
  line: string;
  at: number;
}

/** The key of an update in the Inbox (dismiss and snooze): apart from the card keys. */
export function updateEntryKey(update: Pick<InboxUpdate, "id">): string {
  return `update:${update.id}`;
}

/** The subject of an update: the lead thread of a child (or any update with a thread), else the work item. */
export function updateSubject(update: Pick<InboxUpdate, "projectId" | "itemId" | "threadId">): string {
  return update.threadId ? `thread:${update.projectId}:${update.threadId}` : `item:${update.projectId}:${update.itemId}`;
}

/** The subject of a card: the thread of a lead question, else the work item. */
export function cardSubject(card: NeedsYouCard): string {
  return card.kind === "lead_question" && card.threadId
    ? `thread:${card.projectId}:${card.threadId}`
    : `item:${card.projectId}:${card.itemId}`;
}

/**
 * The Done and Snooze key of a subject's updates: the subject at its newest event. A newer event gives a new key, so
 * the subject comes back after Done (or before its snooze ends).
 */
export function subjectMarkKey(subject: string, newestUpdateId: string): string {
  return `subject:${subject}@${newestUpdateId}`;
}

function time(value: string): number {
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

/** A question of an agent is a question; a permission or a plan is an approval. */
function questionKind(requestKind: string): { kind: string; mark: string } {
  return requestKind === "permission" || requestKind === "plan" ? { kind: "Approval", mark: "!" } : { kind: "Question", mark: "?" };
}

export function needsYouEntry(card: NeedsYouCard): InboxEntry {
  const key = needsYouCardKey(card);
  const base = {
    key, group: "needs" as const, card, projectId: card.projectId, itemId: card.itemId, title: card.title, at: time(card.since),
    subject: cardSubject(card), history: [], earlier: 0, markKeys: [key],
  };
  switch (card.kind) {
    case "lead_question": {
      const who = card.delegationId ? "A child session" : "The lead";
      return { ...base, ...questionKind(card.requestKind), tone: "warn", threadId: card.threadId, pullRequests: [], line: `${who} asks ${requestKindText(card.requestKind)}.` };
    }
    case "dispatch_question":
      return { ...base, ...questionKind(card.requestKind), tone: "warn", threadId: null, pullRequests: [], line: `The agent asks ${requestKindText(card.requestKind)}.` };
    case "dispatch_held": {
      const kind = card.reason === "deadline" ? "Time limit reached" : card.reason === "turn_limit" ? "Turn limit reached" : "Session held";
      const line = card.canSubmitForReview ? "The session stopped; its pull request can go to review." : heldReasonText(card.reason) ?? `The session stopped (${card.reason}).`;
      return { ...base, kind, mark: "!", tone: "warn", threadId: null, pullRequests: card.pullRequests, line };
    }
    case "sand_grant":
      return { ...base, kind: "Grant needed", mark: "!", tone: "warn", threadId: null, pullRequests: [], line: "Grant Orchestra in Sand under Settings → Services, then resume the session." };
    case "timed_out":
      return card.reason === "review"
        ? { ...base, kind: "Review", mark: "PR", tone: "info", threadId: null, pullRequests: card.submission?.pullRequests ?? [], line: "In review for more than a day." }
        : { ...base, kind: "Not started", mark: "!", tone: "warn", threadId: null, pullRequests: [], line: "Ready for more than a day, and no session started it." };
    case "return_limit":
      return { ...base, kind: "Return limit", mark: "↩", tone: "warn", threadId: null, pullRequests: [], line: "Returned too many times: it is back in Proposed." };
  }
}

function pullRequestLine(pullRequests: readonly SessionPullRequest[]): string | null {
  const first = pullRequests[0];
  if (!first) return null;
  const more = pullRequests.length > 1 ? ` and ${pullRequests.length - 1} more` : "";
  return `Pull request ${first.repository} #${first.number}${more}.`;
}

/** The words of a failed run or child: the Sand end code. */
export function failureText(result: string | null): string {
  if (result === "start_failed") return "The session did not start in time.";
  if (result === "deadline") return "The session reached its time limit.";
  if (result === "turn_limit") return "The session reached its turn limit.";
  return result ? `The session ended: ${result}.` : "The session failed.";
}

/** The kind, mark, tone and line of an update; `withPullRequests`: the line names its pull requests. */
function updateWords(update: InboxUpdate, withPullRequests: boolean): { kind: string; mark: string; tone: Tone; line: string } {
  const prs = withPullRequests ? pullRequestLine(update.pullRequests) : null;
  switch (update.kind) {
    case "work_comment":
      return { kind: "Comment", mark: "•", tone: "neutral", line: update.summary ?? "New comment." };
    case "work_done":
      return { kind: "Work done", mark: "✓", tone: "ok", line: prs ?? (update.result === "recorded" ? "Recorded as done outside Orchestra." : "Moved to Done.") };
    case "run_done":
      return { kind: "Run done", mark: "✓", tone: "ok", line: `Submitted for review.${prs ? ` ${prs}` : ""}` };
    case "run_failed":
      return { kind: "Run failed", mark: "×", tone: "danger", line: failureText(update.result) };
    case "child_done":
      return { kind: "Child done", mark: "✓", tone: "ok", line: update.summary ?? prs ?? "The child session ended." };
    case "child_failed":
      return { kind: "Child failed", mark: "×", tone: "danger", line: failureText(update.result) };
    default:
      return { kind: "Update", mark: "•", tone: "neutral", line: prs ?? "" };
  }
}

/** An update as an event of its subject's history. */
export function updateEvent(update: InboxUpdate): InboxEvent {
  const { kind, tone, line } = updateWords(update, false);
  return { key: updateEntryKey(update), kind, tone, title: update.title, line, at: time(update.at) };
}

/** One update as an entry of its own (a failed run in Needs you). */
export function updateEntry(update: InboxUpdate): InboxEntry {
  const key = updateEntryKey(update);
  return {
    key, group: "update", update, projectId: update.projectId, itemId: update.itemId, threadId: update.threadId,
    title: update.title, at: time(update.at), pullRequests: update.pullRequests, subject: updateSubject(update),
    history: [updateEvent(update)], earlier: 0, markKeys: [key], ...updateWords(update, true),
  };
}

/** The pull requests of several lists, each once (by URL), in their first order. */
export function uniquePullRequests(lists: readonly (readonly SessionPullRequest[])[]): SessionPullRequest[] {
  const seen = new Set<string>();
  const out: SessionPullRequest[] = [];
  for (const list of lists) for (const pr of list) {
    const key = pr.url || `${pr.repository}#${pr.number}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(pr);
  }
  return out;
}

/**
 * The entry of a subject's updates (newest first, at least one): the newest event with the count of the earlier ones,
 * the history and the pull requests of them all.
 */
export function subjectEntry(updates: readonly InboxUpdate[]): InboxEntry {
  const newest = updates[0]!;
  const head = updateEntry(newest);
  const key = subjectMarkKey(head.subject, newest.id);
  return {
    ...head, key, markKeys: [key], history: updates.map(updateEvent), earlier: updates.length - 1,
    pullRequests: uniquePullRequests(updates.map((update) => update.pullRequests)),
  };
}

/** A card or a failed run in All with the updates of its subject: one entry, both Done and Snooze keys. */
function withSubjectUpdates(entry: InboxEntry, subject: InboxEntry): InboxEntry {
  return {
    ...entry,
    history: subject.history,
    earlier: subject.history.filter((event) => event.key !== entry.key).length,
    pullRequests: uniquePullRequests([entry.pullRequests, subject.pullRequests]),
    markKeys: [...entry.markKeys, ...subject.markKeys],
  };
}

/** The state of a card's work item: a work state, "checking" (its board is not read yet) or "unknown" (not found). */
export type ItemStatus = string;

export interface InboxInput {
  cards: readonly NeedsYouCard[];
  /** Null: the service has no Updates. */
  updates: readonly InboxUpdate[] | null;
  /** The state of each card's item by `needsYouItemKey`. */
  itemStates: ReadonlyMap<string, ItemStatus>;
  /** The dismissed and the snoozed keys at this time (`hiddenNeedsYouKeys`). */
  hidden: ReadonlySet<string>;
  /**
   * The person's notify kinds (`inboxNotify`): Needs you leaves out the questions, approvals or reviews that are not in
   * it, and with `failed-runs` it also has the failed runs and children of Updates. No value: every card, no update.
   */
  notify?: readonly InboxNotifyKind[];
}

/**
 * The entries of the Inbox, newest first, in two groups. A card shows when it is not hidden and its item is open (an
 * item that is not found shows; one still being checked does not, yet). Updates: one entry per subject, of the updates
 * that are not hidden one by one (an older mark), unless the subject is hidden at its newest event.
 */
export function inboxEntries({ cards, updates, itemStates, hidden, notify }: InboxInput): { needs: InboxEntry[]; updates: InboxEntry[] } {
  const needs = cards.filter((card) => {
    if (hidden.has(needsYouCardKey(card))) return false;
    if (notify && !cardNotified(card, notify)) return false;
    const state = itemStates.get(needsYouItemKey(card));
    return state !== undefined && state !== "checking" && !needsYouItemIsTerminal(state as never);
  }).map(needsYouEntry);
  const seen = new Set<string>();
  const bySubject = new Map<string, InboxUpdate[]>();
  for (const update of updates ?? []) {
    const key = updateEntryKey(update);
    if (seen.has(key) || hidden.has(key)) continue;
    seen.add(key);
    const subject = updateSubject(update);
    const list = bySubject.get(subject);
    if (list) list.push(update); else bySubject.set(subject, [update]);
  }
  const updateEntries = [...bySubject.values()]
    .map((list) => subjectEntry([...list].sort((a, b) => time(b.at) - time(a.at) || a.id.localeCompare(b.id))))
    .filter((entry) => !hidden.has(entry.key));
  const failed = notify ? failedRunUpdates(updates, notify, hidden).map(updateEntry) : [];
  return { needs: newestFirst([...needs, ...failed]), updates: newestFirst(updateEntries) };
}

function newestFirst(entries: InboxEntry[]): InboxEntry[] {
  return entries.sort((a, b) => b.at - a.at || a.key.localeCompare(b.key));
}

/**
 * The entries of a tab. All: Needs you first, then the updates. A subject's updates join the first Needs you entry of
 * the same subject (a failed run of `failed-runs` is in both groups: All shows it once, in Needs you).
 */
export function entriesOfTab(groups: { needs: InboxEntry[]; updates: InboxEntry[] }, tab: InboxTab): InboxEntry[] {
  if (tab === "needs") return groups.needs;
  if (tab === "updates") return groups.updates;
  const subjects = new Map(groups.updates.map((entry) => [entry.subject, entry]));
  const joined = new Set<string>();
  const needs = groups.needs.map((entry) => {
    const subject = subjects.get(entry.subject);
    if (!subject || joined.has(entry.subject)) return entry;
    joined.add(entry.subject);
    return withSubjectUpdates(entry, subject);
  });
  return [...needs, ...groups.updates.filter((entry) => !joined.has(entry.subject))];
}

/** The selected key: the current one when it is still in the list, else the first entry (or null). */
export function keepSelection(entries: readonly InboxEntry[], current: string | null): string | null {
  if (current !== null && entries.some((entry) => entry.key === current)) return current;
  return entries[0]?.key ?? null;
}

/** j/k: the key `delta` entries away from the current one, kept in the list. */
export function moveSelection(entries: readonly InboxEntry[], current: string | null, delta: number): string | null {
  if (entries.length === 0) return null;
  const index = entries.findIndex((entry) => entry.key === current);
  if (index < 0) return entries[0]!.key;
  return entries[Math.min(entries.length - 1, Math.max(0, index + delta))]!.key;
}

/** After Done or Snooze: the entry after the removed one, else the one before it, else null. */
export function selectionAfterRemoval(entries: readonly InboxEntry[], removed: string): string | null {
  const index = entries.findIndex((entry) => entry.key === removed);
  if (index < 0) return keepSelection(entries, null);
  return entries[index + 1]?.key ?? entries[index - 1]?.key ?? null;
}

/** Where Enter and "Open" go: the thread of a lead entry, else the work item. */
export function entryRoute(entry: InboxEntry): Route {
  if (entry.threadId) return { page: "thread", projectId: entry.projectId, threadId: entry.threadId };
  return entry.itemId ? { page: "item", projectId: entry.projectId, itemId: entry.itemId } : { page: "project", id: entry.projectId };
}

/** "Project · thread": the thread title only when it is not the entry title. */
export function entryWhere(entry: InboxEntry, projectName: string, threadTitle: string | undefined): string {
  return threadTitle && threadTitle !== entry.title ? `${projectName} · ${threadTitle}` : projectName;
}

export interface SnoozeChoice { id: string; label: string; until: number }

/**
 * The snooze times from `now` (local time): in 1 hour, in 3 hours, tomorrow at 08:00 (H), and next Monday at 08:00.
 */
export function snoozeChoices(now: Date): SnoozeChoice[] {
  const at8 = (days: number) => {
    const day = new Date(now.getFullYear(), now.getMonth(), now.getDate() + days, 8, 0, 0, 0);
    return day.getTime();
  };
  const toMonday = ((8 - now.getDay()) % 7) || 7;
  return [
    { id: "hour", label: "In 1 hour", until: now.getTime() + 60 * 60 * 1000 },
    { id: "3-hours", label: "In 3 hours", until: now.getTime() + 3 * 60 * 60 * 1000 },
    { id: "tomorrow", label: "Tomorrow, 08:00", until: at8(1) },
    { id: "monday", label: "Next Monday, 08:00", until: at8(toMonday) },
  ];
}

/** The snooze of the H key: tomorrow at 08:00. */
export function defaultSnooze(now: Date): number {
  return snoozeChoices(now).find((choice) => choice.id === "tomorrow")!.until;
}

/** Whether a request accepts an answer in the person's own words: a question, or a choice that allows another answer, with one question. */
export function acceptsOwnWords(request: { kind: string; allowOther?: boolean; questions?: readonly unknown[] } | undefined): boolean {
  if (!request) return false;
  if (request.kind !== "question" && !(request.kind === "choice" && request.allowOther)) return false;
  return (request.questions?.length ?? 1) === 1;
}
