#!/usr/bin/env bun
/**
 * Prove that `orchestra-agent acp` writes NOTHING to stdout but protocol frames.
 *
 * stdout is the protocol channel. A stray `console.log`, a tool that prints, a dependency's
 * warning — any of them corrupts the frame stream, and the failure looks like a protocol bug
 * rather than a logging bug, which is what makes it expensive. An audit of what *currently*
 * reaches stdout is not a guarantee; this drives a real subprocess through a real session
 * (including a tool call that produces output) and classifies every line it emits.
 *
 * Prints one line per stdout line: `FRAME <method-or-id>` or `NOT_A_FRAME <text>`.
 * The caller counts. Exits non-zero only if the probe itself could not run.
 */
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { encodeFrame, NdjsonDecoder, ACP_METHODS, ACP_PROTOCOL_VERSION } from "@orchestra/agent";

const CLI = join(import.meta.dir, "..", "src", "Orchestra.Agent", "src", "cli.ts");

const dir = mkdtempSync(join(tmpdir(), "acp-probe-"));
writeFileSync(join(dir, "hello.txt"), "hello from the probe\n", "utf8");

// A scripted session that does the things most likely to print: run a shell command whose output
// is large and chatty, and read a file. Both are executed inside the subprocess.
const script = [
  {
    text: "Looking around.",
    toolCalls: [{ name: "bash", arguments: { command: "echo probe-output && ls -la" } }],
  },
  {
    text: "And reading.",
    toolCalls: [{ name: "read", arguments: { path: "hello.txt" } }],
  },
  { text: "Done." },
];
const scriptPath = join(dir, "script.json");
writeFileSync(scriptPath, JSON.stringify(script), "utf8");

const proc = Bun.spawn(
  [process.execPath, "run", CLI, "acp", "--cwd", dir, "--scripted-provider", scriptPath],
  { cwd: dir, stdin: "pipe", stdout: "pipe", stderr: "pipe" },
);

const stdin = proc.stdin as { write(s: string): void; flush?: () => void; end(): void };
const send = (id: number, method: string, params?: unknown) => {
  stdin.write(encodeFrame({ jsonrpc: "2.0", id, method, params }));
  stdin.flush?.();
};

send(1, ACP_METHODS.initialize, { protocolVersion: ACP_PROTOCOL_VERSION });
send(2, ACP_METHODS.sessionNew, { cwd: dir, mcpServers: [] });

// The session id is only known from the reply, and this probe is about *lines*, not correlation,
// so it reads until session/new is answered, then prompts.
const decoder = new NdjsonDecoder();
const rawLines: string[] = [];
let sessionId = "";
let promptSent = false;

const reader = (proc.stdout as ReadableStream<Uint8Array>).getReader();
const textDecoder = new TextDecoder();
let carry = "";

const deadline = Date.now() + 60_000;
while (Date.now() < deadline) {
  const { done, value } = await reader.read();
  if (done) break;
  const chunk = textDecoder.decode(value, { stream: true });

  // Collected verbatim, before any parsing: the point is to see what was WRITTEN, not what
  // could be interpreted. A decoder that skipped junk would hide exactly the bug being hunted.
  carry += chunk;
  const lines = carry.split("\n");
  carry = lines.pop() ?? "";
  for (const line of lines) if (line.trim()) rawLines.push(line);

  for (const result of decoder.push(chunk)) {
    if (!result.ok) continue;
    const msg = result.message as { id?: number; result?: { sessionId?: string } };
    if (msg.id === 2 && msg.result?.sessionId) {
      sessionId = msg.result.sessionId;
      send(3, ACP_METHODS.sessionPrompt, {
        sessionId,
        prompt: [{ type: "text", text: "have a look around" }],
      });
      promptSent = true;
    }
    if (promptSent && msg.id === 3) {
      stdin.end();
      break;
    }
  }
  if (promptSent && rawLines.some((l) => l.includes('"id":3'))) break;
}

if (carry.trim()) rawLines.push(carry);

try {
  proc.kill();
} catch {}

if (rawLines.length === 0) {
  console.error("probe produced no stdout at all — the agent never started");
  process.exit(1);
}

for (const line of rawLines) {
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    console.log(`NOT_A_FRAME ${line.slice(0, 200)}`);
    continue;
  }
  const msg = parsed as Record<string, unknown>;
  if (msg?.jsonrpc !== "2.0") {
    console.log(`NOT_A_FRAME ${line.slice(0, 200)}`);
    continue;
  }
  console.log(`FRAME ${String(msg.method ?? `reply:${String(msg.id)}`)}`);
}
