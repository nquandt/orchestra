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
