import { existsSync } from "node:fs";
import { resolve } from "node:path";
import type { ToolDefinition } from "../types.js";

const DEFAULT_TIMEOUT_MS = 120_000;

export const bashTool: ToolDefinition = {
  name: "bash",
  description: "Execute a shell command and return its stdout/stderr.",
  parameters: {
    type: "object",
    properties: {
      command: { type: "string", description: "The shell command to run" },
      cwd: { type: "string", description: "Working directory (defaults to the session cwd)" },
      timeout_ms: { type: "number", description: "Timeout in milliseconds" },
    },
    required: ["command"],
  },
  async execute(args, ctx) {
    const command = String(args.command ?? "");
    if (!command) return { content: "Error: command is required", isError: true };

    // Resolved against the session cwd, not passed through.
    //
    // A model naturally writes `cwd: "project-1-bug-fix"` — relative to the repo it
    // is looking at. Handed to Bun.spawn verbatim that resolves against the *worker
    // process's* cwd instead, the directory does not exist there, and spawn fails
    // with ENOENT reported against the **binary name**: "no such file or directory,
    // posix_spawn 'bash'". Which reads as "bash is not installed" and is not: in one
    // observed session the agent spent five tool calls hunting a missing shell that
    // was on the PATH the whole time, while every command without a `cwd` worked.
    const requested = typeof args.cwd === "string" && args.cwd ? args.cwd : null;
    const cwd = requested ? resolve(ctx.cwd, requested) : ctx.cwd;
    if (!existsSync(cwd)) {
      // Say which directory, and against what it was resolved. The alternative is
      // the ENOENT above, which blames the shell for the caller's path.
      return {
        content:
          `Error: working directory not found: ${cwd}` +
          (requested ? ` (resolved from "${requested}" relative to ${ctx.cwd})` : ""),
        isError: true,
      };
    }

    const timeoutMs = typeof args.timeout_ms === "number" ? args.timeout_ms : DEFAULT_TIMEOUT_MS;

    const proc = Bun.spawn(["bash", "-c", command], {
      cwd,
      stdout: "pipe",
      stderr: "pipe",
      signal: ctx.signal,
    });

    let output = "";
    const timer = setTimeout(() => proc.kill(), timeoutMs);
    const pump = async (stream: ReadableStream<Uint8Array>) => {
      const reader = stream.getReader();
      const decoder = new TextDecoder();
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        const chunk = decoder.decode(value, { stream: true });
        output += chunk;
        ctx.onChunk?.(chunk);
      }
    };

    try {
      await Promise.all([pump(proc.stdout as ReadableStream<Uint8Array>), pump(proc.stderr as ReadableStream<Uint8Array>)]);
      const exitCode = await proc.exited;
      clearTimeout(timer);
      if (exitCode !== 0) {
        return { content: `${output}\n[exit code ${exitCode}]`, isError: true };
      }
      return { content: output, isError: false };
    } catch (err) {
      clearTimeout(timer);
      return { content: `Error running command: ${(err as Error).message}`, isError: true };
    }
  },
};
