import type { AgentMode, ToolDefinition } from "../types.js";
import { bashTool } from "./bash.js";
import { readTool } from "./read.js";
import { writeTool } from "./write.js";
import { editTool } from "./edit.js";
import { globTool } from "./glob.js";
import { grepTool } from "./grep.js";
import { gitCommitTool } from "./git-commit.js";
import { readOnlyBashTool } from "./readonly-bash.js";
import { buildPlanTool, type PlanEntry, type PlanHandler } from "./plan.js";

export function buildTools(): ToolDefinition[] {
  return [bashTool, readTool, writeTool, editTool, globTool, grepTool, gitCommitTool];
}

export interface BuildToolsOptions {
  /** Called when the agent publishes a plan. Required for the `plan` tool to be offered. */
  onPlan?: PlanHandler;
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
    case "agent":
      return buildTools();
  }
}

export {
  bashTool,
  readTool,
  writeTool,
  editTool,
  globTool,
  grepTool,
  gitCommitTool,
  readOnlyBashTool,
  buildPlanTool,
};
export type { PlanEntry, PlanHandler };
