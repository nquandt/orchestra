// The Inbox list: the Needs you cards and the Updates as one kind of entry, the tabs, the order and the keys.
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
  pullRequests: SessionPullRequest[];
}
export type InboxEntry =
  | EntryBase & { group: "needs"; card: NeedsYouCard }
  | EntryBase & { group: "update"; update: InboxUpdate };

/** The key of an update in the Inbox (dismiss and snooze): apart from the card keys. */
export function updateEntryKey(update: Pick<InboxUpdate, "id">): string {
  return `update:${update.id}`;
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
  const base = { key: needsYouCardKey(card), group: "needs" as const, card, projectId: card.projectId, itemId: card.itemId, title: card.title, at: time(card.since) };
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

export function updateEntry(update: InboxUpdate): InboxEntry {
  const base = {
    key: updateEntryKey(update), group: "update" as const, update, projectId: update.projectId, itemId: update.itemId,
    threadId: update.threadId, title: update.title, at: time(update.at), pullRequests: update.pullRequests,
  };
  const prs = pullRequestLine(update.pullRequests);
  switch (update.kind) {
    case "work_done":
      return { ...base, kind: "Work done", mark: "✓", tone: "ok", line: prs ?? (update.result === "recorded" ? "Recorded as done outside Orchestra." : "Moved to Done.") };
    case "run_done":
      return { ...base, kind: "Run done", mark: "✓", tone: "ok", line: `Submitted for review.${prs ? ` ${prs}` : ""}` };
    case "run_failed":
      return { ...base, kind: "Run failed", mark: "×", tone: "danger", line: failureText(update.result) };
    case "child_done":
      return { ...base, kind: "Child done", mark: "✓", tone: "ok", line: update.summary ?? prs ?? "The child session ended." };
    case "child_failed":
      return { ...base, kind: "Child failed", mark: "×", tone: "danger", line: failureText(update.result) };
    default:
      return { ...base, kind: "Update", mark: "•", tone: "neutral", line: prs ?? "" };
  }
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
 * item that is not found shows; one still being checked does not, yet). An update shows when it is not hidden.
 */
export function inboxEntries({ cards, updates, itemStates, hidden, notify }: InboxInput): { needs: InboxEntry[]; updates: InboxEntry[] } {
  const needs = cards.filter((card) => {
    if (hidden.has(needsYouCardKey(card))) return false;
    if (notify && !cardNotified(card, notify)) return false;
    const state = itemStates.get(needsYouItemKey(card));
    return state !== undefined && state !== "checking" && !needsYouItemIsTerminal(state as never);
  }).map(needsYouEntry);
  const seen = new Set<string>();
  const updateEntries = (updates ?? []).filter((update) => {
    const key = updateEntryKey(update);
    if (seen.has(key) || hidden.has(key)) return false;
    seen.add(key);
    return true;
  }).map(updateEntry);
  const failed = notify ? failedRunUpdates(updates, notify, hidden).map(updateEntry) : [];
  return { needs: newestFirst([...needs, ...failed]), updates: newestFirst(updateEntries) };
}

function newestFirst(entries: InboxEntry[]): InboxEntry[] {
  return entries.sort((a, b) => b.at - a.at || a.key.localeCompare(b.key));
}

/** The entries of a tab. All: Needs you first, then the updates. */
export function entriesOfTab(groups: { needs: InboxEntry[]; updates: InboxEntry[] }, tab: InboxTab): InboxEntry[] {
  if (tab === "needs") return groups.needs;
  if (tab === "updates") return groups.updates;
  // A failed run can be in both groups (`failed-runs`): All shows it once, in Needs you.
  const inNeeds = new Set(groups.needs.map((entry) => entry.key));
  return [...groups.needs, ...groups.updates.filter((entry) => !inNeeds.has(entry.key))];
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
