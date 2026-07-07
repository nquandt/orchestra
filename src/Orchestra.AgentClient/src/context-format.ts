import type { ContextUsage } from "./transcript-types.js";

function formatTokenCount(n: number): string {
  if (n >= 10_000) return `${Math.round(n / 1000)}k`;
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k`;
  return String(n);
}

/** Status-bar label for estimated prompt fill vs model context window. */
export function formatContextUsage(usage: ContextUsage): string {
  const pct = usage.contextWindow > 0 ? Math.min(100, Math.round((usage.estimatedTokens / usage.contextWindow) * 100)) : 0;
  return `ctx ${formatTokenCount(usage.estimatedTokens)}/${formatTokenCount(usage.contextWindow)} (${pct}%)`;
}

export function formatCompactionMessage(messagesFolded: number, newSummaryLength: number): string {
  return `⊟ Context compacted · folded ${messagesFolded} message${messagesFolded === 1 ? "" : "s"} · summary ${formatTokenCount(newSummaryLength)} chars`;
}
