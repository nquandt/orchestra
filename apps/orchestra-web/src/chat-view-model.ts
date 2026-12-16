import type { LeadDelegation, LeadThread, LeadTranscript, LeadTranscriptItem, SessionPullRequest, ThreadDetail } from "@orchestra/orchestra-contract";
import { leadPromptText } from "@orchestra/orchestra-contract/lead-prompt.ts";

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

/**
 * The text of a prompt of a Sand session that is not known as a lead thread here (the project session page, the live
 * session of a work item): a lead's role prompt shows only the person's request, by its text.
 */
export function sessionPromptText(prompt: { text: string }): string | null {
  return leadPromptText(prompt.text);
}

/**
 * A transcript item as the person may see it: the role prompt of the lead shows only the person's request (null:
 * none). The server maps it already (by prompt ID); an older server sends the role prompt, thus the text rule here.
 */
export function visibleTranscriptItem(item: LeadTranscriptItem): LeadTranscriptItem | null {
  if (item.kind !== "user") return item;
  const text = leadPromptText(item.text);
  if (text === null) return null;
  return text === item.text ? item : { ...item, text };
}

/**
 * The last message of a chat: the last message of the person or the lead, else the last tool line. The role prompt
 * of the lead shows only the person's request.
 */
export function lastChatMessage(items: readonly LeadTranscriptItem[]): LeadTranscriptItem | null {
  let last: LeadTranscriptItem | null = null;
  for (let index = items.length - 1; index >= 0; index -= 1) {
    const item = visibleTranscriptItem(items[index]!);
    if (!item) continue;
    if (item.kind !== "tool" && item.text.trim()) return item;
    last ??= item;
  }
  return last;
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

/** A tool call that delegates work to a child session (`lead_delegate`, with or without a server prefix). */
export function isLeadTaskTool(name: string): boolean {
  return /(?:^|[^a-z])lead_delegate$/i.test(name);
}

/**
 * The child session of a `lead_delegate` tool call: the child whose ID is in the tool output (the tool returns the
 * delegation), else the oldest child with the title of the tool input. Null: none (the call failed or is still running).
 */
export function taskDelegation(detail: { type: string; input?: unknown; output?: unknown }, children: readonly LeadDelegation[]): LeadDelegation | null {
  if (detail.type !== "other") return null;
  let output = "";
  try { output = typeof detail.output === "string" ? detail.output : JSON.stringify(detail.output ?? ""); } catch { output = ""; }
  const byId = children.find((child) => output.includes(`"${child.id}"`));
  if (byId) return byId;
  const input = detail.input as { title?: unknown } | undefined;
  const title = typeof input?.title === "string" ? input.title.trim() : "";
  if (!title) return null;
  return [...children].sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt)).find((child) => child.title.trim() === title) ?? null;
}

/** The pull requests of the thread's child sessions, oldest first, each once. */
export function threadPullRequests(thread: Pick<LeadThread, "children">): SessionPullRequest[] {
  const seen = new Set<string>();
  const out: SessionPullRequest[] = [];
  for (const child of thread.children) {
    for (const pr of child.pullRequests ?? []) {
      if (seen.has(pr.url)) continue;
      seen.add(pr.url);
      out.push(pr);
    }
  }
  return out;
}

/** The sandbox line of the context column, from the Sand session of the lead (null: not known to the page). */
export function sandboxStateText(thread: Pick<LeadThread, "state" | "sandboxName">, session: { status: LeadSessionState["status"]; sandboxId?: string } | null): string {
  if (thread.state === "archived") return "Stopped: the thread is archived.";
  if (thread.state === "starting") return "Starting.";
  if (!session) return thread.sandboxName ? "Not known: open the thread with your Sand sign-in." : "No sandbox yet.";
  switch (session.status) {
    case "starting": return "Starting.";
    case "running": return "Running: the lead works.";
    case "moving": return "Moving to new compute.";
    case "failed": return "Failed.";
    case "archived": return "Stopped.";
    case "paused": return "Paused.";
    default: return session.sandboxId ? "Ready: the lead waits for you." : "Saved, no compute: the next message starts it again.";
  }
}

/** A row of the read-only transcript: one item, or (compact) a run of tool lines as one line. */
export type ReadOnlyRow =
  | { type: "item"; item: LeadTranscriptItem }
  | { type: "steps"; key: string; items: LeadTranscriptItem[] };

/** The rows of a read-only transcript: the role prompt shows only the person's request; compact folds each run of tool lines. */
export function readOnlyRows(items: readonly LeadTranscriptItem[], level: ThreadDetail): ReadOnlyRow[] {
  const rows: ReadOnlyRow[] = [];
  let steps: Extract<ReadOnlyRow, { type: "steps" }> | null = null;
  for (const item of items) {
    if (item.kind === "user") {
      const visible = visibleTranscriptItem(item);
      if (visible === null) continue;
      steps = null;
      rows.push({ type: "item", item: visible });
      continue;
    }
    if (item.kind === "tool" && level === "compact") {
      if (!steps) rows.push(steps = { type: "steps", key: `steps:${item.id}`, items: [] });
      steps.items.push(item);
      continue;
    }
    steps = null;
    rows.push({ type: "item", item });
  }
  return rows;
}

/** The detail levels in the order of the switch, with their words. */
export const THREAD_DETAIL_LEVELS: readonly { id: ThreadDetail; label: string }[] = [
  { id: "compact", label: "Compact" },
  { id: "detailed", label: "Detailed" },
  { id: "verbose", label: "Verbose" },
];
