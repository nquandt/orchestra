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
    const cwd = typeof args.cwd === "string" ? args.cwd : ctx.cwd;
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
