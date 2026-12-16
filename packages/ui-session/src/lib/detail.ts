// The detail levels of a transcript: which items show as their own row, which fold into one line. Pure, thus tested
// without a page (test/detail.test.ts).
import type { Item, NoticeLevel } from "@orchestra/client-core/types.ts";

/**
 * - compact: the messages, and one line per group of agent steps ("4 steps · 1 task · show").
 * - detailed: each step as a row (tool name, target, status), task cards.
 * - verbose: as detailed, with the tool output open.
 */
export type DetailLevel = "compact" | "detailed" | "verbose";
export const DETAIL_LEVELS: readonly DetailLevel[] = ["compact", "detailed", "verbose"];

export type TranscriptRow =
  /** One item of the store. */
  | { type: "item"; key: string; id: string }
  /** Agent steps in a row (tool calls, thoughts, to-do lists, background jobs, tasks): one line in compact. */
  | { type: "steps"; key: string; ids: string[]; steps: number; tasks: number }
  /** The setup lines of the control plane (making and starting the sandbox) before the agent's first output. */
  | { type: "setup"; key: string; ids: string[] };

export interface RowOptions {
  /** A task: a tool call that hands work to another agent (a delegation). A subagent is always a task. */
  isTask?: (item: Extract<Item, { kind: "tool_call" }>) => boolean;
  /** Items to leave out. */
  hidden?: (item: Item) => boolean;
}

const STEP_KINDS: ReadonlySet<Item["kind"]> = new Set(["tool_call", "reasoning", "subagent", "todo", "background_job"]);

/**
 * A setup line: a notice of the control plane before the agent said or did anything, at any level. A failed step (for
 * example a clone that could not reach its host) is a setup line too, so the setup row can say that it failed.
 */
function isSetupNotice(item: Item): boolean {
  return item.kind === "notice";
}

/**
 * The rows of a transcript at a detail level, from its top-level item ids in order. The setup notices before the
 * agent's first output fold into one row at every level. In compact, each run of agent steps folds into one row.
 * A row key stays the same while a group grows, so a virtual list keeps its measured height.
 */
export function transcriptRows(ids: readonly string[], get: (id: string) => Item | undefined, level: DetailLevel, options: RowOptions = {}): TranscriptRow[] {
  const rows: TranscriptRow[] = [];
  let agentStarted = false;
  let setup: Extract<TranscriptRow, { type: "setup" }> | null = null;
  let steps: Extract<TranscriptRow, { type: "steps" }> | null = null;
  for (const id of ids) {
    const item = get(id);
    if (!item || options.hidden?.(item)) continue;
    if (!agentStarted && isSetupNotice(item)) {
      if (!setup) rows.push(setup = { type: "setup", key: `setup:${id}`, ids: [] });
      setup.ids.push(id);
      continue;
    }
    if (item.kind !== "user_message" && item.kind !== "notice") agentStarted = true;
    if (level === "compact" && STEP_KINDS.has(item.kind)) {
      if (!steps) rows.push(steps = { type: "steps", key: `steps:${id}`, ids: [], steps: 0, tasks: 0 });
      steps.ids.push(id);
      if (item.kind === "subagent" || (item.kind === "tool_call" && options.isTask?.(item))) steps.tasks += 1;
      else if (item.kind === "tool_call" || item.kind === "background_job") steps.steps += 1;
      continue;
    }
    steps = null;
    rows.push({ type: "item", key: id, id });
  }
  return rows;
}

/** The line of a folded group: "4 steps · 1 task". A group of thoughts only is "Thought". */
export function stepsLabel(row: { steps: number; tasks: number }): string {
  const parts: string[] = [];
  if (row.steps > 0) parts.push(`${row.steps} ${row.steps === 1 ? "step" : "steps"}`);
  if (row.tasks > 0) parts.push(`${row.tasks} ${row.tasks === 1 ? "task" : "tasks"}`);
  return parts.length > 0 ? parts.join(" · ") : "Thought";
}

/** A line of the setup row: its text and the level of its notice. */
export interface SetupStep { text: string; level: NoticeLevel }

/** The state of the setup row: ok, or the worst level of its steps. */
export type SetupTone = "ok" | "warn" | "danger";

export interface SetupSummary {
  /** "Setup · 8 steps", "Setup · 8 steps · 1 failed", "Setup · 3 steps · 1 warning". */
  label: string;
  /** The last line, the state while the sandbox starts. */
  last: string;
  /** Steps that failed (error notices) and steps with a warning (warn notices). */
  failed: number;
  warnings: number;
  tone: SetupTone;
  /** The line to keep visible under a closed row: the last failed step, else the last warning; null when all is well. */
  problem: { text: string; tone: "warn" | "danger" } | null;
}

/** The line and state of the setup row from its steps in order. */
export function setupSummary(steps: readonly SetupStep[]): SetupSummary {
  const failedSteps = steps.filter((step) => step.level === "error");
  const warnSteps = steps.filter((step) => step.level === "warn");
  const parts = [`Setup · ${steps.length} ${steps.length === 1 ? "step" : "steps"}`];
  if (failedSteps.length > 0) parts.push(`${failedSteps.length} failed`);
  if (warnSteps.length > 0) parts.push(`${warnSteps.length} ${warnSteps.length === 1 ? "warning" : "warnings"}`);
  const failedLast = failedSteps.at(-1);
  const warnLast = warnSteps.at(-1);
  return {
    label: parts.join(" · "),
    last: steps.at(-1)?.text ?? "",
    failed: failedSteps.length,
    warnings: warnSteps.length,
    tone: failedLast ? "danger" : warnLast ? "warn" : "ok",
    problem: failedLast ? { text: failedLast.text, tone: "danger" } : warnLast ? { text: warnLast.text, tone: "warn" } : null,
  };
}
