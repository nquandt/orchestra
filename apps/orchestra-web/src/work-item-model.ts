// What the work item flyout and the New work item dialog show: plain functions, so that `bun test` checks them.
import type { DispatchState, TrackingMode, WorkState, WorkSubmission, WorkTransition } from "@orchestra/orchestra-contract";

/**
 * The short key of a work item for the flyout header and the command menu. Work items have no project key and number:
 * the key is the first six characters of the ID (`wi_<uuid>`), upper case. The full ID is in the link and the title.
 */
export function workItemKey(id: string): string {
  const body = id.startsWith("wi_") ? id.slice(3) : id;
  const short = body.replace(/[^A-Za-z0-9]/g, "").slice(0, 6).toUpperCase();
  return short ? `WI-${short}` : id;
}

/** The address of the full page of a work item, for Copy link: the page address without its hash, then the item hash. */
export function workItemLink(pageAddress: string, projectId: string, itemId: string): string {
  const base = pageAddress.split("#")[0]!;
  return `${base}#/projects/${encodeURIComponent(projectId)}/work/${encodeURIComponent(itemId)}`;
}

/**
 * The brief of an item in two parts: the text, and the acceptance items (the list lines of the brief: `- `, `* `, `1. `
 * and task boxes `- [ ] `). The text keeps its other lines and loses the list lines; empty edges are trimmed.
 */
export function briefParts(description: string): { text: string; acceptance: string[] } {
  const acceptance: string[] = [];
  const text: string[] = [];
  for (const line of description.split(/\r?\n/)) {
    const item = /^\s*(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?(.*\S)\s*$/.exec(line);
    if (item) acceptance.push(item[1]!);
    else text.push(line);
  }
  return { text: text.join("\n").replace(/\n{3,}/g, "\n\n").trim(), acceptance };
}

/** Simple issues: a done or cancelled item is closed; every other state is open. */
const closed = (state: WorkState) => state === "done" || state === "cancelled";

/** The status of an item in words: Open or Closed for simple issues, else the work state. */
export function statusText(state: WorkState, mode: TrackingMode, labels: Record<WorkState, string>): string {
  if (mode === "simple") return closed(state) ? "Closed" : "Open";
  return labels[state];
}

export type StatusAction = "promote" | "done" | "return" | "cancel";
export interface StatusMove { action: StatusAction; label: string }

/**
 * The status changes a person can make on an item (the API moves; an agent run makes the other moves). Workflow: Ready
 * from Proposed (promote), Done or back to Ready from In review, Cancelled from each open state. Simple issues: one move
 * to Closed (Done from In review, else a cancel).
 */
export function statusMoves(state: WorkState, mode: TrackingMode): StatusMove[] {
  if (closed(state)) return [];
  if (mode === "simple") return [state === "in_review" ? { action: "done", label: "Closed" } : { action: "cancel", label: "Closed" }];
  const moves: StatusMove[] = [];
  if (state === "proposed") moves.push({ action: "promote", label: "Ready" });
  if (state === "in_review") moves.push({ action: "done", label: "Done" }, { action: "return", label: "Ready (return)" });
  moves.push({ action: "cancel", label: "Cancelled" });
  return moves;
}

export const priorityText = (priority: number): string => priority === 0 ? "No priority" : String(priority);

/** The assignee of an item: the agent run while it runs (or waits), else not assigned. Work items have no person assignee. */
export function assigneeText(dispatchState: DispatchState | null | undefined, requester: string | null): string {
  if (!dispatchState || dispatchState === "settled") return "Not assigned";
  return requester ? `Agent run (started by ${requester})` : "Agent run";
}

/**
 * The repositories that an item names: those of the branch rule of its submission, then those of its pull requests,
 * once each. Empty: the item names none (it may be about any repository of the project).
 */
export function itemRepositories(submission: Pick<WorkSubmission, "branch" | "pullRequests"> | null | undefined): string[] {
  if (!submission) return [];
  return [...new Set([...(submission.branch?.repositories ?? []), ...submission.pullRequests.map((pullRequest) => pullRequest.repository)])];
}

export type AgentRunAction = { kind: "start" | "resume" | "cancel"; label: string };

/**
 * The agent run button of the flyout, or null. Start on a ready item with no run (or an ended one), Resume a failed
 * (held) run, Cancel a live run. None when the person may not write or this Orchestra has no Sand connection.
 */
export function agentRunAction(input: {
  state: WorkState;
  dispatchState: DispatchState | null | undefined;
  dispatchKnown: boolean;
  dispatchEnabled: boolean;
  writable: boolean;
}): AgentRunAction | null {
  const { state, dispatchState, dispatchKnown, dispatchEnabled, writable } = input;
  if (!writable || !dispatchKnown) return null;
  if (dispatchState === "held") return { kind: "resume", label: "Resume agent run" };
  if (dispatchState && dispatchState !== "settled") return { kind: "cancel", label: "Cancel agent run" };
  if (state === "ready" && dispatchEnabled) return { kind: "start", label: "Start agent run" };
  return null;
}

export type ActivityTone = "info" | "warn" | "danger" | "ok" | "neutral";
export interface ActivityRow { key: string; text: string; at: string; tone: ActivityTone; href?: string }

const RUN_WORDS: Record<DispatchState, { text: string; tone: ActivityTone }> = {
  requested: { text: "starting", tone: "info" },
  active: { text: "running", tone: "info" },
  retry_wait: { text: "waiting to retry", tone: "info" },
  held: { text: "failed", tone: "danger" },
  settled: { text: "ended", tone: "neutral" },
};

/**
 * The activity of the flyout, newest first: the agent run (its state; "waiting for your answer" when it asks), the pull
 * requests of the item, and the status changes. At most `limit` rows; the full page has the whole history.
 */
export function flyoutActivity(input: {
  transitions: readonly WorkTransition[];
  dispatch: { state: DispatchState; updatedAt: string; result: string | null; asking: boolean } | null | undefined;
  pullRequests: readonly { url: string | null; text: string }[];
  submittedAt: string | null;
  statusLabel: (state: WorkState) => string;
  causeText: (cause: string) => string;
  limit?: number;
}): ActivityRow[] {
  const rows: ActivityRow[] = [];
  const { dispatch } = input;
  if (dispatch) {
    const words = dispatch.asking ? { text: "waiting for your answer", tone: "warn" as const } : RUN_WORDS[dispatch.state];
    const result = dispatch.state === "settled" && dispatch.result ? ` (${dispatch.result})` : "";
    rows.push({ key: "run", text: `Agent run · ${words.text}${result}`, at: dispatch.updatedAt, tone: words.tone });
  }
  for (const [index, pullRequest] of input.pullRequests.entries()) {
    rows.push({ key: `pr:${index}`, text: pullRequest.text, at: input.submittedAt ?? "", tone: "ok", ...(pullRequest.url ? { href: pullRequest.url } : {}) });
  }
  for (const [index, transition] of input.transitions.entries()) {
    const text = transition.from === null
      ? `Created · ${input.statusLabel(transition.to)}`
      : `${input.statusLabel(transition.from)} → ${input.statusLabel(transition.to)} · ${input.causeText(transition.cause)}`;
    rows.push({ key: `move:${index}`, text, at: transition.at, tone: "neutral" });
  }
  // Newest first; a row with no time (a pull request of an old submission) after the rows that have one.
  const time = (row: ActivityRow) => row.at ? Date.parse(row.at) : -Infinity;
  return rows.map((row, index) => ({ row, index })).sort((a, b) => time(b.row) - time(a.row) || a.index - b.index)
    .map(({ row }) => row).slice(0, input.limit ?? 6);
}

/**
 * The status chip of the New work item dialog: the states a new item can have. Workflow: Proposed or Ready. Simple
 * issues: none (a new issue is open; it is made Ready, so an agent run can start). Threads only: no work items.
 */
export function newItemStatusOptions(mode: TrackingMode): ("proposed" | "ready")[] {
  return mode === "workflow" ? ["proposed", "ready"] : [];
}

export interface NewItemDraft { title: string; brief: string; status: "proposed" | "ready"; priority: number }

/**
 * The create call of the dialog, or null when the title is empty. Simple issues make a Ready item. "Create and start
 * agent run" makes a Ready item too: a run starts only from Ready.
 */
export function newItemRequest(draft: NewItemDraft, mode: TrackingMode, startRun: boolean):
  { title: string; description: string; priority: number; state: "proposed" | "ready" } | null {
  const title = draft.title.trim();
  if (!title || mode === "threads") return null;
  const state = startRun || mode === "simple" ? "ready" : draft.status;
  return { title: title.slice(0, 200), description: draft.brief, priority: Math.max(-1000, Math.min(1000, Math.trunc(draft.priority) || 0)), state };
}

/** The priority choices of the dialog chip (the API takes -1000 to 1000; higher comes first). */
export const PRIORITY_CHOICES: readonly { value: number; label: string }[] = [
  { value: 0, label: "No priority" },
  { value: 3, label: "High (3)" },
  { value: 2, label: "Medium (2)" },
  { value: 1, label: "Low (1)" },
];
