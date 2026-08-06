import type { AgentMode, ToolDefinition } from "../types.js";
import { buildBashTool } from "./bash.js";
import { readTool } from "./read.js";
import { writeTool } from "./write.js";
import { editTool } from "./edit.js";
import { globTool } from "./glob.js";
import { grepTool } from "./grep.js";
import { gitCommitTool } from "./git-commit.js";
import { readOnlyBashTool } from "./readonly-bash.js";
import { buildPlanTool, formatPlanAsInstruction, type PlanEntry, type PlanHandler } from "./plan.js";
import {
  buildBashOutputTool,
  buildBashKillTool,
  createBackgroundBashRegistry,
  killAllBackground,
  type BackgroundBashRegistry,
} from "./background-bash.js";

export function buildTools(backgroundBash?: BackgroundBashRegistry): ToolDefinition[] {
  return [buildBashTool(backgroundBash), readTool, writeTool, editTool, globTool, grepTool, gitCommitTool];
}

export interface BuildToolsOptions {
  /** Called when the agent publishes a plan. Required for the `plan` tool to be offered. */
  onPlan?: PlanHandler;
  /**
   * Registry backing `run_in_background`/`bash_output`/`bash_kill`. Agent-mode only —
   * starting a persistent process is no more "read-only investigation" than a file write,
   * so `plan`/`ask` never receive it regardless of whether one is supplied.
   */
  backgroundBash?: BackgroundBashRegistry;
}

/**
 * The tool set for a mode. This *is* the enforcement: a tool absent from the list is
 * refused by construction, because dispatch is `state.tools.find(...)` in `loop.ts` and
 * an unknown name already produces an error result the model can see and adapt to.
 * Nothing about a mode is enforced by prompt text.
 */
export function buildToolsForMode(
  mode: AgentMode,
  options: BuildToolsOptions = {},
): ToolDefinition[] {
  const readOnly = [readOnlyBashTool, readTool, globTool, grepTool];
  switch (mode) {
    case "plan":
      // Without an onPlan sink the plan tool would accept a plan and drop it, which is
      // worse than not offering it: the model would believe the user had seen it.
      return options.onPlan ? [...readOnly, buildPlanTool(options.onPlan)] : readOnly;
    case "ask":
      return readOnly;
    case "agent": {
      const bg = options.backgroundBash;
      // Build (build_from_plan) lands the agent here with a published plan and no other
      // way to check steps off as it finishes them — plan mode's onPlan sink already
      // flows into this mode's options, it was just never turned into a tool here.
      return [
        ...buildTools(bg),
        ...(bg ? [buildBashOutputTool(bg), buildBashKillTool(bg)] : []),
        ...(options.onPlan ? [buildPlanTool(options.onPlan)] : []),
      ];
    }
  }
}

/**
 * A note for the model itself, meant to be appended to the system prompt whenever the
 * mode (and therefore `buildToolsForMode`'s output) changes.
 *
 * `setTools` swaps the tool list silently — nothing else about a mode switch reaches
 * the model's own context. A model has no other way to learn its capabilities changed
 * mid-conversation, and a weak model left to infer it from trial and error can settle
 * on the wrong answer: in one observed session, a model that had just used the real
 * bash tool successfully still told the user it "can't run npm install... this mode
 * only allows read-only actions" two turns later, because nothing had told it the read-only
 * restriction from the mode it started in no longer applied. Built from the live tool
 * list so this can never drift from what the model actually has.
 */
export function describeModeForModel(mode: AgentMode, tools: ToolDefinition[]): string {
  const toolLines = tools.map((t) => `- ${t.name}: ${t.description}`).join("\n");
  const guidance =
    mode === "plan"
      ? " You cannot write or edit files, or run anything but the listed read-only " +
        "commands, in this mode. To share your plan, call the `plan` tool with the " +
        "complete ordered list of steps — a plan written as prose in your reply is " +
        "not visible to the user the way a published plan is, so always call `plan` " +
        "rather than only describing the plan in text."
      : mode === "agent"
        ? " Any read-only restriction from a previous ask or plan mode in this " +
          "conversation no longer applies: bash here is unrestricted, and write, edit, " +
          "and git_commit are available. Do not refuse or hedge on running a command " +
          "(e.g. `npm install`) on the assumption that this session is still read-only. " +
          "If a plan was published earlier (or you were handed one to build from), the " +
          "`plan` tool is also available here — call it again with updated `status` " +
          "values as you complete each step, so the published plan reflects real " +
          "progress instead of going stale the moment execution starts."
        : "";

  return (
    `Mode is now "${mode}". This supersedes anything implied by an earlier mode in ` +
    `this conversation.${guidance}\n\nTools available right now:\n${toolLines}`
  );
}

export {
  buildBashTool,
  readTool,
  writeTool,
  editTool,
  globTool,
  grepTool,
  gitCommitTool,
  readOnlyBashTool,
  buildPlanTool,
  formatPlanAsInstruction,
  buildBashOutputTool,
  buildBashKillTool,
  createBackgroundBashRegistry,
  killAllBackground,
};
export type { PlanEntry, PlanHandler, BackgroundBashRegistry };
