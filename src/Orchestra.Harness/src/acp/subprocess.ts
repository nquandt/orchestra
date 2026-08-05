import type { AcpTransport } from "./executor.js";

export interface SpawnAcpAgentOptions {
  binary: string;
  args: string[];
  cwd: string;
  env?: Record<string, string>;
  /** Agent stdout — the protocol channel. Chunks are arbitrary; the decoder reframes. */
  receive: (chunk: string) => void;
  onExit: (code: number) => void;
  /** Agent stderr — diagnostics only. Never parsed. */
  log: (message: string) => void;
}

/**
 * Spawn an ACP agent and wire its pipes.
 *
 * stdin/stdout are the protocol; stderr is logged verbatim and never interpreted. The
 * asymmetry is the point: an agent that logs to stdout corrupts the frame stream, and
 * an agent that logs to stderr is simply noisy. Our own server enforces its half by
 * redirecting `process.stdout.write` after capturing the real handle.
 */
export async function spawnAcpAgent(opts: SpawnAcpAgentOptions): Promise<AcpTransport> {
  const proc = Bun.spawn([opts.binary, ...opts.args], {
    cwd: opts.cwd,
    env: { ...process.env, ...(opts.env ?? {}) },
    stdin: "pipe",
    stdout: "pipe",
    stderr: "pipe",
  });

  const decoderText = new TextDecoder();

  const pumpStdout = async () => {
    const reader = (proc.stdout as ReadableStream<Uint8Array>).getReader();
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      opts.receive(decoderText.decode(value, { stream: true }));
    }
  };

  const pumpStderr = async () => {
    const reader = (proc.stderr as ReadableStream<Uint8Array>).getReader();
    const errDecoder = new TextDecoder();
    let carry = "";
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      carry += errDecoder.decode(value, { stream: true });
      const lines = carry.split("\n");
      carry = lines.pop() ?? "";
      for (const line of lines) if (line.trim()) opts.log(line);
    }
    if (carry.trim()) opts.log(carry);
  };

  void pumpStdout();
  void pumpStderr();

  const exited = proc.exited.then((code) => {
    opts.onExit(code ?? 0);
    return code ?? 0;
  });

  const writer = (proc.stdin as { write(data: string): void; flush?: () => void; end(): void });

  return {
    send(frame: string) {
      writer.write(frame);
      writer.flush?.();
    },
    exited,
    async kill() {
      try {
        writer.end();
      } catch {}
      proc.kill();
      await exited;
    },
  };
}
