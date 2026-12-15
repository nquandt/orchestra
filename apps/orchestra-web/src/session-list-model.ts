import type { LeadThread } from "@orchestra/orchestra-contract";

export type LeadThreadStatus = "Needs you" | "Failed" | "Running" | "Idle" | "Cannot open";

export const DEFAULT_LEAD_THREAD_TITLE = "Project lead thread";

export function leadThreadStatus(thread: LeadThread, unavailableSessionIds?: ReadonlySet<string>): LeadThreadStatus {
  if (thread.state === "archived") return "Idle";
  if (thread.sessionId && unavailableSessionIds?.has(thread.sessionId)) return "Cannot open";
  if (thread.openRequests.length > 0 || thread.children.some((child) => child.state === "proposed" || child.openRequests.length > 0)) {
    return "Needs you";
  }
  if (thread.children.some((child) => child.state === "failed")) return "Failed";
  if (thread.state === "starting" || thread.state === "open" || thread.children.some((child) => child.state === "approved" || child.state === "running")) {
    return "Running";
  }
  return "Idle";
}

/** Use the first goal line for new and legacy threads that still have the generic title. */
export function leadThreadTitleFromGoal(goal: string): string {
  const firstLine = goal.trim().split(/\r?\n/, 1)[0]?.trim() ?? "";
  const words = firstLine.match(/\S+/g) ?? [];
  let title = "";
  for (const word of words) {
    const candidate = title ? `${title} ${word}` : word;
    if ([...candidate].length <= 60) title = candidate;
    else return title || [...word].slice(0, 60).join("");
  }
  return title;
}

export function leadThreadDisplayTitle(title: string, firstMessage?: string | null): string {
  return title === DEFAULT_LEAD_THREAD_TITLE && firstMessage?.trim()
    ? leadThreadTitleFromGoal(firstMessage)
    : title;
}

export function orderLeadThreads(threads: readonly LeadThread[], unavailableSessionIds?: ReadonlySet<string>): LeadThread[] {
  return [...threads].sort((a, b) => {
    const aNeedsYou = leadThreadStatus(a, unavailableSessionIds) === "Needs you";
    const bNeedsYou = leadThreadStatus(b, unavailableSessionIds) === "Needs you";
    if (aNeedsYou !== bNeedsYou) return aNeedsYou ? -1 : 1;
    const aActivity = Date.parse(a.lastActivityAt);
    const bActivity = Date.parse(b.lastActivityAt);
    return (Number.isFinite(bActivity) ? bActivity : 0) - (Number.isFinite(aActivity) ? aActivity : 0);
  });
}
