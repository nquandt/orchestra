import type { NeedsYouCard, WorkItem } from "@orchestra/orchestra-contract";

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
export function countNeedsYouCards(cards: readonly NeedsYouCard[], states: ReadonlyMap<string, string>, dismissed: ReadonlySet<string>): number {
  return cards.filter((card) => {
    const state = states.get(needsYouItemKey(card));
    return !dismissed.has(needsYouCardKey(card)) && !needsYouItemIsTerminal(state as WorkItem["state"] | undefined);
  }).length;
}
