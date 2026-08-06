import type { Subprocess } from "bun";
import type { ToolDefinition } from "../types.js";
import { killProcessGroup } from "./process-group.js";

/** Retained per background process — a background task is expected to run and emit far
 * more than a single synchronous command ever would, so its budget is generous relative
 * to a single-call cap, but still bounded: an unbounded buffer on an hour-long `npm run
 * dev` would be a real memory leak in the worker process. */
const MAX_BUFFER_CHARS = 20_000;

/** Returned per `bash_output` poll — a poll answers "what happened since I last checked,"
 * an inherently smaller and more recent slice than a whole buffer dump, so it can afford
 * to be a little larger than a single synchronous result's cap without approaching it. */
const MAX_POLL_CHARS = 4_000;

interface BackgroundProcess {
  id: string;
  command: string;
  proc: Subprocess;
  /** Full accumulated output, capped at MAX_BUFFER_CHARS (oldest dropped first). */
  buffer: string;
  /** How many chars of `buffer` have already been returned by a previous poll. */
  cursor: number;
  status: "running" | "exited" | "killed";
  exitCode: number | null;
  startedAt: number;
}

/**
 * Per-session registry of background processes. One instance must live for the whole
 * session and be reused across every mode switch — see `AgentHarness`/`AcpServer`'s
 * `backgroundBash` field, which is constructed once and passed by the same reference into
 * `buildToolsForMode` every time, exactly like `onPlan`.
 */
export type BackgroundBashRegistry = Map<string, BackgroundProcess>;

export function createBackgroundBashRegistry(): BackgroundBashRegistry {
  return new Map();
}

let idCounter = 0;
function nextShellId(): string {
  return `bg-${Date.now().toString(36)}-${++idCounter}`;
}

function appendCapped(bp: BackgroundProcess, chunk: string): void {
  bp.buffer += chunk;
  if (bp.buffer.length > MAX_BUFFER_CHARS) {
    const drop = bp.buffer.length - MAX_BUFFER_CHARS;
    bp.buffer = bp.buffer.slice(drop);
    // Keep the cursor valid against the shifted buffer — it must never point past the end.
    bp.cursor = Math.max(0, bp.cursor - drop);
  }
}

/**
 * Start `command` detached and return immediately with its id — the `run_in_background`
 * path of the `bash` tool. The pump loops below are NOT awaited by the caller: they keep
 * running as a detached continuation after `execute()` has already returned control to the
 * model, which is the one genuinely new concurrency shape in this codebase (verified with
 * a throwaway spike: two concurrent detached `Bun.spawn` children, read independently and
 * out of spawn order, before this was written — see the plan for that verification).
 */
export function spawnBackground(command: string, cwd: string, registry: BackgroundBashRegistry): string {
  const proc = Bun.spawn(["bash", "-c", command], {
    cwd,
    stdout: "pipe",
    stderr: "pipe",
    detached: true,
  });
  const id = nextShellId();
  const bp: BackgroundProcess = {
    id,
    command,
    proc,
    buffer: "",
    cursor: 0,
    status: "running",
    exitCode: null,
    startedAt: Date.now(),
  };
  registry.set(id, bp);

  const pump = async (stream: ReadableStream<Uint8Array>) => {
    const reader = stream.getReader();
    const decoder = new TextDecoder();
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      appendCapped(bp, decoder.decode(value, { stream: true }));
    }
  };
  void Promise.all([
    pump(proc.stdout as ReadableStream<Uint8Array>),
    pump(proc.stderr as ReadableStream<Uint8Array>),
  ])
    .then(() => proc.exited)
    .then((code) => {
      // A kill in flight already set "killed" — don't let the natural exit race overwrite it.
      bp.status = bp.status === "killed" ? "killed" : "exited";
      bp.exitCode = code;
    })
    .catch(() => {
      /* stream error after the process already went away — leave status as last observed */
    });

  return id;
}

/** Kill every still-running process in the registry — used on session/harness teardown. */
export function killAllBackground(registry: BackgroundBashRegistry): void {
  for (const bp of registry.values()) {
    if (bp.status === "running") {
      killProcessGroup(bp.proc);
      bp.status = "killed";
    }
  }
}

export function buildBashOutputTool(registry: BackgroundBashRegistry): ToolDefinition {
  return {
    name: "bash_output",
    description: "Get new output from a background shell since the last check, plus its status.",
    parameters: {
      type: "object",
      properties: {
        shell_id: { type: "string", description: "The id returned when the shell was started" },
      },
      required: ["shell_id"],
    },
    async execute(args) {
      const id = String(args.shell_id ?? "");
      const bp = registry.get(id);
      if (!bp) return { content: `Error: no background shell "${id}"`, isError: true };

      const rest = bp.buffer.slice(bp.cursor);
      const truncated = rest.length > MAX_POLL_CHARS;
      const chunk = truncated ? `${rest.slice(0, MAX_POLL_CHARS)}\n… [truncated]` : rest;
      // Advance past the whole new segment, even the truncated part: "ask more precisely
      // next time" rather than partial-delivery bookkeeping across polls.
      bp.cursor = bp.buffer.length;

      const statusLine =
        bp.status === "running"
          ? "status: running"
          : `status: ${bp.status}${bp.exitCode !== null ? ` (exit code ${bp.exitCode})` : ""}`;
      return { content: `${statusLine}\n\n${chunk || "(no new output)"}`, isError: false };
    },
  };
}

export function buildBashKillTool(registry: BackgroundBashRegistry): ToolDefinition {
  return {
    name: "bash_kill",
    description: "Stop a background shell started with run_in_background.",
    parameters: {
      type: "object",
      properties: {
        shell_id: { type: "string", description: "The id returned when the shell was started" },
      },
      required: ["shell_id"],
    },
    async execute(args) {
      const id = String(args.shell_id ?? "");
      const bp = registry.get(id);
      if (!bp) return { content: `Error: no background shell "${id}"`, isError: true };
      if (bp.status !== "running") {
        return { content: `Shell ${id} is already ${bp.status}.`, isError: false };
      }
      killProcessGroup(bp.proc);
      bp.status = "killed";
      return { content: `Shell ${id} killed.`, isError: false };
    },
  };
}
