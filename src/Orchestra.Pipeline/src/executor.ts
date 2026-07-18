import type { ResolvedStep } from "./schema.ts";
import { StepHeartbeat, type HeartbeatConfig } from "./step-heartbeat.ts";

export interface StepExecutionResult {
  stepId: string;
  success: boolean;
  exitCode: number;
  skipped: boolean;
  skippedReason?: string;
  durationMs: number;
}

export interface StepExecutionOptions {
  repoDir: string;
  env: NodeJS.ProcessEnv;
  onOutput?: (chunk: string, stream: "stdout" | "stderr") => void;
  onHeartbeat?: (elapsedMs: number) => void;
  heartbeatConfig?: HeartbeatConfig;
}

async function streamLines(
  stream: ReadableStream<Uint8Array> | null | undefined,
  label: "stdout" | "stderr",
  onOutput?: (chunk: string, stream: "stdout" | "stderr") => void,
): Promise<void> {
  if (!stream) return;
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split(/\r?\n/);
    buffer = lines.pop() ?? "";
    for (const line of lines) {
      const formatted = line.length > 0 ? line : "";
      if (onOutput) onOutput(formatted, label);
      else if (label === "stderr") console.error(formatted);
      else console.log(formatted);
    }
  }

  if (buffer.length > 0) {
    if (onOutput) onOutput(buffer, label);
    else if (label === "stderr") console.error(buffer);
    else console.log(buffer);
  }
}

export async function executeStep(
  step: ResolvedStep,
  options: StepExecutionOptions,
): Promise<StepExecutionResult> {
  const started = performance.now();
  const cwd = step.workingDirectory
    ? `${options.repoDir.replace(/\/$/, "")}/${step.workingDirectory.replace(/^\//, "")}`
    : options.repoDir;

  // Plain -c, NOT -lc: a login shell sources /etc/profile, which rebuilds PATH
  // and silently drops provisioned tools (e.g. dotnet installed into toolsDir).
  const proc = Bun.spawn(["bash", "-c", step.run], {
    cwd,
    env: {
      ...options.env,
      ...step.env,
    },
    stdout: "pipe",
    stderr: "pipe",
    timeout: step.timeout ? step.timeout * 1000 : undefined,
  });

  const heartbeat = new StepHeartbeat(
    (elapsedMs) => options.onHeartbeat?.(elapsedMs),
    options.heartbeatConfig,
  );
  heartbeat.start();

  try {
    await Promise.all([
      streamLines(proc.stdout, "stdout", options.onOutput),
      streamLines(proc.stderr, "stderr", options.onOutput),
    ]);

    const exitCode = await proc.exited;
    const durationMs = Math.round(performance.now() - started);

    return {
      stepId: step.id,
      success: exitCode === 0,
      exitCode,
      skipped: false,
      durationMs,
    };
  } finally {
    heartbeat.stop();
  }
}

export function skippedStep(
  stepId: string,
  reason: string,
): StepExecutionResult {
  return {
    stepId,
    success: true,
    exitCode: 0,
    skipped: true,
    skippedReason: reason,
    durationMs: 0,
  };
}
