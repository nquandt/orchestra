import { Glob } from "bun";
import type { ToolDefinition } from "../types.js";
import { shouldSkipRelativePath } from "./path-filters.js";

export const globTool: ToolDefinition = {
  name: "glob",
  description: "Find files matching a glob pattern.",
  parameters: {
    type: "object",
    properties: {
      pattern: { type: "string", description: "Glob pattern, e.g. **/*.ts" },
      path: { type: "string", description: "Directory to search from (defaults to cwd)" },
    },
    required: ["pattern"],
  },
  async execute(args, ctx) {
    const pattern = String(args.pattern ?? "");
    if (!pattern) return { content: "Error: pattern is required", isError: true };
    const cwd = typeof args.path === "string" ? args.path : ctx.cwd;
    try {
      const glob = new Glob(pattern);
      const matches: string[] = [];
      for await (const file of glob.scan({ cwd, dot: false })) {
        if (shouldSkipRelativePath(file)) continue;
        matches.push(file);
        if (matches.length >= 500) break;
      }
      return { content: matches.join("\n") || "(no matches)", isError: false };
    } catch (err) {
      return { content: `Error running glob: ${(err as Error).message}`, isError: true };
    }
  },
};
