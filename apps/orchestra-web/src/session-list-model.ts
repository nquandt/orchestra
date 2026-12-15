import type { LeadThread } from "@orchestra/orchestra-contract";
import { chatHeaderState, type LeadSessionState } from "./chat-view-model.ts";

export type LeadThreadStatus = "Needs you" | "Failed" | "Running" | "Idle" | "Cannot open";

export const DEFAULT_LEAD_THREAD_TITLE = "Project lead thread";

/**
 * The status of a chat in the sidebar. It is the state of the chat header (`chatHeaderState`), in sidebar words, so
 * the sidebar row and the header of one chat never disagree. `sessionStates`: the Sand state of the lead sessions of
 * the person (by session ID), as the header sees them; a chat whose session state is not known is Running while open.
 */
export function leadThreadStatus(thread: LeadThread, unavailableSessionIds?: ReadonlySet<string>, sessionStates?: ReadonlyMap<string, LeadSessionState>): LeadThreadStatus {
  const cannotOpen = thread.state !== "archived" && !!thread.sessionId && !!unavailableSessionIds?.has(thread.sessionId);
  const session = thread.sessionId ? sessionStates?.get(thread.sessionId) ?? null : null;
  return LEAD_THREAD_STATUS_BY_WORD[chatHeaderState(thread, session, cannotOpen).word] ?? "Idle";
}

const LEAD_THREAD_STATUS_BY_WORD: Record<string, LeadThreadStatus> = {
  "cannot open": "Cannot open",
  "waiting for you": "Needs you",
  failed: "Failed",
  running: "Running",
  idle: "Idle",
  done: "Idle",
};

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
function attentionRank(thread: LeadThread, unavailableSessionIds?: ReadonlySet<string>, sessionStates?: ReadonlyMap<string, LeadSessionState>): number {
  if (leadThreadStatus(thread, unavailableSessionIds, sessionStates) !== "Needs you") return 2;
  return thread.openRequests.length > 0 || thread.children.some((child) => child.openRequests.length > 0) ? 0 : 1;
}

/** Chats with an open question come first until it is answered, then other chats that need the person, then by last activity. */
export function orderLeadThreads(threads: readonly LeadThread[], unavailableSessionIds?: ReadonlySet<string>, sessionStates?: ReadonlyMap<string, LeadSessionState>): LeadThread[] {
  return [...threads].sort((a, b) => {
    const rank = attentionRank(a, unavailableSessionIds, sessionStates) - attentionRank(b, unavailableSessionIds, sessionStates);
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
