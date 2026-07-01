import type { ToolDefinition } from "../types.js";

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
    const path = typeof args.path === "string" ? args.path : ".";
    const extraFlags = typeof args.flags === "string" ? args.flags.split(/\s+/).filter(Boolean) : [];

    const proc = Bun.spawn(["rg", "-n", ...extraFlags, pattern, path], {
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
  },
};
