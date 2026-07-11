import { Glob } from "bun";
import { join, relative, resolve } from "node:path";
import type { ToolDefinition } from "../types.js";
import { shouldSkipRelativePath } from "./path-filters.js";

export const globTool: ToolDefinition = {
  name: "glob",
  description: "Find files matching a glob pattern. Returns paths relative to the session cwd (usable with read).",
  parameters: {
    type: "object",
    properties: {
      pattern: { type: "string", description: "Glob pattern, e.g. **/*.ts" },
      path: { type: "string", description: "Directory to search from, relative to cwd (defaults to cwd)" },
    },
    required: ["pattern"],
  },
  async execute(args, ctx) {
    const pattern = String(args.pattern ?? "");
    if (!pattern) return { content: "Error: pattern is required", isError: true };
    const searchRoot =
      typeof args.path === "string" ? resolve(ctx.cwd, args.path) : ctx.cwd;
    try {
      const glob = new Glob(pattern);
      const matches: string[] = [];
      for await (const file of glob.scan({ cwd: searchRoot, dot: false })) {
        // path.relative uses backslashes on Windows; tool output is always POSIX-style
        const relToCtx = relative(ctx.cwd, join(searchRoot, file)).replaceAll("\\", "/");
        if (shouldSkipRelativePath(relToCtx)) continue;
        matches.push(relToCtx);
        if (matches.length >= 500) break;
      }
      return { content: matches.join("\n") || "(no matches)", isError: false };
    } catch (err) {
      return { content: `Error running glob: ${(err as Error).message}`, isError: true };
    }
  },
};
