import { existsSync } from "node:fs";
import { resolve } from "node:path";
import type { ToolDefinition } from "../types.js";
import { killProcessGroup } from "./process-group.js";
import { spawnBackground, type BackgroundBashRegistry } from "./background-bash.js";

const DEFAULT_TIMEOUT_MS = 120_000;

/**
 * Build the `bash` tool. `backgroundBash`, when supplied, is what makes
 * `run_in_background: true` available — without a registry to track the process in,
 * that parameter is refused rather than silently ignored (see the `run_in_background`
 * branch below). `readOnlyBashTool` calls this with no registry, which is what keeps
 * background execution out of `plan`/`ask` mode even though the schema still accepts the
 * parameter — a persistent process is no more "read-only investigation" than a file write.
 */
export function buildBashTool(backgroundBash?: BackgroundBashRegistry): ToolDefinition {
  return {
    name: "bash",
    description:
      "Execute a shell command and return its stdout/stderr. Set run_in_background: true " +
      "for a long-running process (e.g. a dev server); it returns immediately with a " +
      "shell_id instead of waiting — poll it with bash_output and stop it with bash_kill.",
    parameters: {
      type: "object",
      properties: {
        command: { type: "string", description: "The shell command to run" },
        cwd: { type: "string", description: "Working directory (defaults to the session cwd)" },
        timeout_ms: { type: "number", description: "Timeout in milliseconds" },
        run_in_background: {
          type: "boolean",
          description: "Run without blocking; returns a shell_id to poll instead of output.",
        },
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

      if (args.run_in_background) {
        if (!backgroundBash) {
          return { content: "Error: run_in_background is not available in this mode", isError: true };
        }
        const id = spawnBackground(command, cwd, backgroundBash);
        return {
          content: `Started in background as ${id}. Use bash_output to check progress.`,
          isError: false,
        };
      }

      const timeoutMs = typeof args.timeout_ms === "number" ? args.timeout_ms : DEFAULT_TIMEOUT_MS;

      // `detached` makes bash a process-group leader (POSIX setsid), so `command` can spawn
      // its own children (`npm start` -> `vite`) inside the *same* group. Without it, killing
      // `proc` on timeout only kills bash itself: a dev server it spawned keeps running,
      // keeps the inherited stdout/stderr pipe open, and `pump()` below never sees `done`,
      // hanging this call — and the whole turn — forever. One observed session did exactly
      // that on `npm start`, with a 10s timeout that never returned control to the model.
      const proc = Bun.spawn(["bash", "-c", command], {
        cwd,
        stdout: "pipe",
        stderr: "pipe",
        signal: ctx.signal,
        detached: true,
      });

      const killGroup = (signal: number | NodeJS.Signals = "SIGKILL") => killProcessGroup(proc, signal);

      let output = "";
      const timer = setTimeout(() => killGroup(), timeoutMs);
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

      // Belt and braces on top of `killGroup`: even a correctly killed group can leave a
      // grandchild that double-forked or otherwise escaped it holding stdout/stderr open, so
      // the pumps above would still never resolve. This deadline guarantees the tool call
      // returns control to the model regardless — a stuck command must never hang the turn.
      let deadlineTimer: ReturnType<typeof setTimeout> | undefined;
      const deadline = new Promise<"timeout">((resolveDeadline) => {
        deadlineTimer = setTimeout(() => resolveDeadline("timeout"), timeoutMs + 2000);
      });

      try {
        const collected = Promise.all([
          pump(proc.stdout as ReadableStream<Uint8Array>),
          pump(proc.stderr as ReadableStream<Uint8Array>),
        ]).then(() => proc.exited);

        const raced = await Promise.race([collected.then((exitCode) => ({ exitCode })), deadline]);
        clearTimeout(timer);
        clearTimeout(deadlineTimer);

        if (raced === "timeout") {
          killGroup();
          return {
            content:
              `${output}\n[timed out after ${timeoutMs}ms — the process was killed, but its output ` +
              "stream did not close (a child process may have outlived it); this may still be running]",
            isError: true,
          };
        }
        if (raced.exitCode !== 0) {
          return { content: `${output}\n[exit code ${raced.exitCode}]`, isError: true };
        }
        return { content: output, isError: false };
      } catch (err) {
        clearTimeout(timer);
        clearTimeout(deadlineTimer);
        return { content: `Error running command: ${(err as Error).message}`, isError: true };
      }
    },
  };
}
