/**
 * Bootstrap-phase logging. Writes to stdout and /tmp/orchestra.log (matching the
 * old entrypoint.sh), so the worker can later replay these lines into the event
 * feed via WorkerContext.emitEntrypointLogs().
 */

import { appendFileSync, writeFileSync } from "node:fs";

const LOG_FILE = "/tmp/orchestra.log";

/** Truncate the bootstrap log file at startup (matches `: > "$LOG_FILE"`). */
export function initBootstrapLog(): void {
  try {
    writeFileSync(LOG_FILE, "");
  } catch {}
}

function append(line: string): void {
  try {
    appendFileSync(LOG_FILE, line + "\n");
  } catch {}
}

export function bootLog(msg: string): void {
  const line = `[orchestra-worker] ${msg}`;
  console.log(line);
  append(line);
}

export function bootErr(msg: string): void {
  const line = `[orchestra-worker] ERROR: ${msg}`;
  console.error(line);
  append(line);
}
