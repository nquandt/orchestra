import type { InboxNotifyKind, InboxUpdate, NeedsYouCard, WorkItem } from "@orchestra/orchestra-contract";

export function needsYouCardKey(card: NeedsYouCard): string {
  return card.kind === "lead_question"
    ? `${card.projectId}:${card.sessionId}:${card.kind}`
    : `${card.projectId}:${card.itemId}:${card.kind}`;
}

export function needsYouItemKey(card: NeedsYouCard): string {
  return `${card.projectId}:${card.itemId}`;
}

export function needsYouItemIsTerminal(state: WorkItem["state"] | null | undefined): boolean {
  return state === "done" || state === "cancelled";
}

export function orderNeedsYouCards(cards: readonly NeedsYouCard[]): NeedsYouCard[] {
  return [...cards].sort((a, b) => {
    const aSince = Date.parse(a.since);
    const bSince = Date.parse(b.since);
    return (Number.isFinite(bSince) ? bSince : 0) - (Number.isFinite(aSince) ? aSince : 0);
  });
}

/** The local storage key prefix of the person's dismissed cards (the key ends with the person's ID). */
export const NEEDS_YOU_DISMISSED_PREFIX = "orchestra.needs-you.dismissed.";

/** The dismissed card keys from their saved JSON; anything else is no dismissed card. */
export function parseDismissedNeedsYou(saved: string | null): Set<string> {
  try {
    const value: unknown = JSON.parse(saved ?? "[]");
    return new Set(Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === "string") : []);
  } catch { return new Set(); }
}

/**
 * The count of the Inbox badge: the cards that are not dismissed and whose item is not done or cancelled. `states`: the
 * state of each card's item by `needsYouItemKey`; an item still being checked or not found counts.
 */
export function countNeedsYouCards(cards: readonly NeedsYouCard[], states: ReadonlyMap<string, string>, dismissed: ReadonlySet<string>, notify?: readonly InboxNotifyKind[]): number {
  return cards.filter((card) => {
    const state = states.get(needsYouItemKey(card));
    return !dismissed.has(needsYouCardKey(card)) && !needsYouItemIsTerminal(state as WorkItem["state"] | undefined)
      && (notify === undefined || cardNotified(card, notify));
  }).length;
}

/**
 * The Inbox notify kind of a card (the `inboxNotify` preference): a question or an approval of an agent, or a review
 * that waits. Null: a card that always needs the person (a held run, a Sand grant, an item that did not start, the
 * return limit); the preference does not hide it.
 */
export function cardNotifyKind(card: NeedsYouCard): InboxNotifyKind | null {
  switch (card.kind) {
    case "lead_question":
    case "dispatch_question":
      return card.requestKind === "permission" || card.requestKind === "plan" ? "approvals" : "questions";
    case "timed_out":
      return card.reason === "review" ? "reviews" : null;
    default:
      return null;
  }
}

/** Whether a card counts and shows in Needs you with the person's notify kinds. */
export function cardNotified(card: NeedsYouCard, notify: readonly InboxNotifyKind[]): boolean {
  const kind = cardNotifyKind(card);
  return kind === null || notify.includes(kind);
}

/** A failed run or child: with the notify kind `failed-runs` it shows in Needs you and counts in the badge. */
export function isFailedRunUpdate(update: Pick<InboxUpdate, "kind">): boolean {
  return update.kind === "run_failed" || update.kind === "child_failed";
}

/** The failed run updates that need the person: only with `failed-runs`, and not dismissed or snoozed (`hidden`, by entry key). */
export function failedRunUpdates<T extends Pick<InboxUpdate, "id" | "kind">>(updates: readonly T[] | null | undefined, notify: readonly InboxNotifyKind[], hidden: ReadonlySet<string>): T[] {
  if (!notify.includes("failed-runs")) return [];
  const seen = new Set<string>();
  return (updates ?? []).filter((update) => {
    const key = `update:${update.id}`;
    if (!isFailedRunUpdate(update) || hidden.has(key) || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** The local storage key prefix of the person's snoozed Inbox entries (the key ends with the person's ID). */
export const NEEDS_YOU_SNOOZED_PREFIX = "orchestra.needs-you.snoozed.";

/**
 * The snoozed entry keys and the time (ms) until which each is snoozed, from their saved JSON (`{ key: until }`);
 * anything else is no snooze. A snooze is local to the browser, as a dismiss.
 */
export function parseSnoozedNeedsYou(saved: string | null): Map<string, number> {
  try {
    const value: unknown = JSON.parse(saved ?? "{}");
    if (typeof value !== "object" || value === null || Array.isArray(value)) return new Map();
    return new Map(Object.entries(value).filter((entry): entry is [string, number] => typeof entry[1] === "number" && Number.isFinite(entry[1])));
  } catch { return new Map(); }
}

/** The JSON to save of the snoozes that have not ended at `now` (an ended snooze is dropped). */
export function serializeSnoozedNeedsYou(snoozed: ReadonlyMap<string, number>, now: number): string {
  return JSON.stringify(Object.fromEntries([...snoozed].filter(([, until]) => until > now)));
}

/** The keys that the Inbox hides at `now`: the dismissed ones and the ones snoozed until later. */
export function hiddenNeedsYouKeys(dismissed: ReadonlySet<string>, snoozed: ReadonlyMap<string, number>, now: number): Set<string> {
  const hidden = new Set(dismissed);
  for (const [key, until] of snoozed) if (until > now) hidden.add(key);
  return hidden;
}

/** The first time after `now` at which a snooze ends, or null: the Inbox and its count show the entry again then. */
export function nextSnoozeEnd(snoozed: ReadonlyMap<string, number>, now: number): number | null {
  let next: number | null = null;
  for (const until of snoozed.values()) if (until > now && (next === null || until < next)) next = until;
  return next;
}
