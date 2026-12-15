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

const INITIAL_REQUEST_MARKER = "\n\nInitial request:\n";

/** The first message of a lead session is the role prompt; the person's goal follows its "Initial request:" line. */
export function leadGoalFromFirstMessage(firstMessage: string): string {
  const at = firstMessage.lastIndexOf(INITIAL_REQUEST_MARKER);
  return at === -1 ? firstMessage : firstMessage.slice(at + INITIAL_REQUEST_MARKER.length);
}

export function leadThreadDisplayTitle(title: string, firstMessage?: string | null): string {
  const goal = firstMessage ? leadGoalFromFirstMessage(firstMessage).trim() : "";
  return title === DEFAULT_LEAD_THREAD_TITLE && goal ? leadThreadTitleFromGoal(goal) : title;
}

/** 0: a question waits for an answer, 1: something else needs the person, 2: the rest. */
function attentionRank(thread: LeadThread, unavailableSessionIds?: ReadonlySet<string>): number {
  if (leadThreadStatus(thread, unavailableSessionIds) !== "Needs you") return 2;
  return thread.openRequests.length > 0 || thread.children.some((child) => child.openRequests.length > 0) ? 0 : 1;
}

/** Chats with an open question come first until it is answered, then other chats that need the person, then by last activity. */
export function orderLeadThreads(threads: readonly LeadThread[], unavailableSessionIds?: ReadonlySet<string>): LeadThread[] {
  return [...threads].sort((a, b) => {
    const rank = attentionRank(a, unavailableSessionIds) - attentionRank(b, unavailableSessionIds);
    if (rank !== 0) return rank;
    const aActivity = Date.parse(a.lastActivityAt);
    const bActivity = Date.parse(b.lastActivityAt);
    return (Number.isFinite(bActivity) ? bActivity : 0) - (Number.isFinite(aActivity) ? aActivity : 0);
  });
}

export function groupSharedLeadThreads(threads: readonly LeadThread[], currentUserId: string): Map<string, LeadThread[]> {
  const grouped = new Map<string, LeadThread[]>();
  for (const thread of orderLeadThreads(threads.filter((item) => item.ownerUserId !== currentUserId && item.visibility === "project"))) {
    const projectThreads = grouped.get(thread.projectId);
    if (projectThreads) projectThreads.push(thread);
    else grouped.set(thread.projectId, [thread]);
  }
  return grouped;
}
