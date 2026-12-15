import type { LeadDelegation, LeadThread, LeadTranscript, LeadTranscriptItem } from "@orchestra/orchestra-contract";

/** The tone of a state dot. The word next to the dot always says the state too (never color alone). */
export type StateTone = "attention" | "running" | "failed" | "done" | "idle";

export interface StateLabel {
  word: string;
  tone: StateTone;
}

export const STATE_DOT: Record<StateTone, string> = {
  attention: "bg-amber-500",
  running: "bg-emerald-500",
  failed: "bg-danger",
  done: "bg-muted-foreground",
  idle: "bg-muted-foreground/50",
};

/** The state of one child session (delegation) as one step of the chat. */
export function delegationStepState(child: LeadDelegation): StateLabel {
  if (child.openRequests.length > 0 || child.state === "proposed") return { word: "waiting for you", tone: "attention" };
  switch (child.state) {
    case "approved": return { word: "starting", tone: "running" };
    case "running": return { word: "running", tone: "running" };
    case "ended": return { word: "done", tone: "done" };
    case "failed": return { word: "failed", tone: "failed" };
    case "rejected": return { word: "rejected", tone: "idle" };
    default: return { word: "cancelled", tone: "idle" };
  }
}

/** The status of the lead session in Sand, when the person can see it. */
export interface LeadSessionState {
  status: "starting" | "idle" | "running" | "paused" | "moving" | "failed" | "archived";
  attention: "none" | "approval" | "input" | "review" | "error";
}

/** The state in the chat header: a dot and a word. */
export function chatHeaderState(thread: LeadThread, session?: LeadSessionState | null, cannotOpen = false): StateLabel {
  if (cannotOpen) return { word: "cannot open", tone: "failed" };
  if (thread.state === "archived" || session?.status === "archived") return { word: "done", tone: "done" };
  if (session?.status === "failed") return { word: "failed", tone: "failed" };
  const childNeedsYou = thread.children.some((child) => child.state === "proposed" || child.openRequests.length > 0);
  if (thread.openRequests.length > 0 || childNeedsYou || (session && session.attention !== "none")) return { word: "waiting for you", tone: "attention" };
  if (thread.children.some((child) => child.state === "failed")) return { word: "failed", tone: "failed" };
  if (thread.state === "starting" || session?.status === "starting" || session?.status === "running" || session?.status === "moving"
    || thread.children.some((child) => child.state === "approved" || child.state === "running")) return { word: "running", tone: "running" };
  if (!session) return { word: "running", tone: "running" };
  return { word: "idle", tone: "idle" };
}

/** Only a running turn can be stopped. */
export function leadCanStop(session?: LeadSessionState | null): boolean {
  return session?.status === "running" || session?.status === "starting";
}

/** The time in which a second Esc stops the lead. */
export const ESCAPE_STOP_WINDOW_MS = 1500;

export interface EscapeStep {
  /** Stop the lead now. */
  stop: boolean;
  /** When the first Esc was pressed, or null when no Esc waits for a second one. */
  armedAt: number | null;
}

/** Esc twice within the window stops the lead. The first Esc only arms; an Esc after the window arms again. */
export function pressEscape(armedAt: number | null, now: number, windowMs = ESCAPE_STOP_WINDOW_MS): EscapeStep {
  if (armedAt !== null && now >= armedAt && now - armedAt <= windowMs) return { stop: true, armedAt: null };
  return { stop: false, armedAt: now };
}

/** The last message of a chat: the last message of the person or the lead, else the last tool line. */
export function lastChatMessage(items: readonly LeadTranscriptItem[]): LeadTranscriptItem | null {
  for (let index = items.length - 1; index >= 0; index -= 1) {
    const item = items[index]!;
    if (item.kind !== "tool" && item.text.trim()) return item;
  }
  return items.at(-1) ?? null;
}

/** The most transcript pages that a preview reads (100 items each). */
export const PREVIEW_PAGE_LIMIT = 50;

/** Reads the transcript pages of a chat in order and keeps its last message. */
export async function loadLastChatMessage(
  page: (after: number) => Promise<LeadTranscript>,
  pageLimit = PREVIEW_PAGE_LIMIT,
): Promise<LeadTranscriptItem | null> {
  let after = 0;
  let lastMessage: LeadTranscriptItem | null = null;
  let lastItem: LeadTranscriptItem | null = null;
  for (let read = 0; read < pageLimit; read += 1) {
    const result = await page(after);
    const message = lastChatMessage(result.items);
    if (message && message.kind !== "tool") lastMessage = message;
    lastItem = result.items.at(-1) ?? lastItem;
    if (!result.hasMore || result.nextAfter <= after) break;
    after = result.nextAfter;
  }
  return lastMessage ?? lastItem;
}

export function chatPreviewText(item: LeadTranscriptItem | null): string {
  if (!item) return "No messages yet.";
  if (item.kind === "tool") return `Tool: ${item.summary}`;
  return `${item.kind === "user" ? "You" : "Lead"}: ${item.text.trim()}`;
}

/** The next row for j/k: it stops at the ends; with no focused row j takes the first and k the last. */
export function moveListFocus(keys: readonly string[], current: string | null, direction: 1 | -1): string | null {
  if (keys.length === 0) return null;
  const index = current === null ? -1 : keys.indexOf(current);
  if (index < 0) return direction > 0 ? keys[0]! : keys[keys.length - 1]!;
  return keys[Math.min(keys.length - 1, Math.max(0, index + direction))]!;
}

export function chatRowKey(chat: { projectId: string; id: string }): string {
  return `${chat.projectId}:${chat.id}`;
}

/** A trimmed title of 1 to 200 characters, or null when it is empty or did not change. */
export function renamedTitle(current: string, draft: string): string | null {
  const title = draft.trim();
  if (!title || title === current) return null;
  // The server counts UTF-16 code units; a cut must not split a surrogate pair.
  if (title.length <= 200) return title;
  const cut = title.slice(0, 200);
  return /[\uD800-\uDBFF]$/.test(cut) ? cut.slice(0, -1) : cut;
}
