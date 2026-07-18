import type { ToolDefinition } from "../types.js";
import { bashTool } from "./bash.js";
import { readTool } from "./read.js";
import { writeTool } from "./write.js";
import { editTool } from "./edit.js";
import { globTool } from "./glob.js";
import { grepTool } from "./grep.js";
import { gitCommitTool } from "./git-commit.js";

export function buildTools(): ToolDefinition[] {
  return [bashTool, readTool, writeTool, editTool, globTool, grepTool, gitCommitTool];
}

export { bashTool, readTool, writeTool, editTool, globTool, grepTool, gitCommitTool };
