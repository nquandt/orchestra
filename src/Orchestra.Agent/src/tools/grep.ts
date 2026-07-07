import { resolve } from "node:path";
import type { ToolDefinition } from "../types.js";
import { searchFilesFallback } from "./grep-fallback.js";
import { resolveRgPath } from "./resolve-rg.js";

export const grepTool: ToolDefinition = {
  name: "grep",
  description: "Search file contents using ripgrep.",
  parameters: {
    type: "object",
    properties: {
      pattern: { type: "string", description: "Regex pattern to search for" },
      path: { type: "string", description: "File or directory to search (defaults to cwd)" },
      flags: { type: "string", description: "Extra ripgrep flags, e.g. \"-i\" for case-insensitive" },
    },
    required: ["pattern"],
  },
  async execute(args, ctx) {
    const pattern = String(args.pattern ?? "");
    if (!pattern) return { content: "Error: pattern is required", isError: true };
    const searchPath = typeof args.path === "string" ? args.path : ".";
    const absPath = resolve(ctx.cwd, searchPath);
    const extraFlags = typeof args.flags === "string" ? args.flags.split(/\s+/).filter(Boolean) : [];
    const caseInsensitive = extraFlags.includes("-i");

    const rg = resolveRgPath();
    if (!rg) {
      const result = searchFilesFallback(pattern, absPath, caseInsensitive);
      if (result.startsWith("Error:")) return { content: result, isError: true };
      return { content: result, isError: false };
    }

    try {
      const proc = Bun.spawn([rg, "-n", ...extraFlags, pattern, absPath], {
        cwd: ctx.cwd,
        stdout: "pipe",
        stderr: "pipe",
      });
      const [stdout, stderr, exitCode] = await Promise.all([
        new Response(proc.stdout).text(),
        new Response(proc.stderr).text(),
        proc.exited,
      ]);
      if (exitCode === 1) return { content: "(no matches)", isError: false };
      if (exitCode !== 0) return { content: stderr || `rg exited with code ${exitCode}`, isError: true };
      return { content: stdout, isError: false };
    } catch (err) {
      const result = searchFilesFallback(pattern, absPath, caseInsensitive);
      if (result.startsWith("Error:")) {
        return { content: `Error: ${(err as Error).message}`, isError: true };
      }
      return { content: result, isError: false };
    }
  },
};
