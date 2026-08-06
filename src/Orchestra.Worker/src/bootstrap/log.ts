/**
 * Bootstrap-phase logging. Writes to stdout and /tmp/orchestra.log (matching the
 * old entrypoint.sh), so the worker can later replay these lines into the event
 * feed via WorkerContext.emitEntrypointLogs().
 */

import { appendFileSync, writeFileSync } from "node:fs";

const LOG_FILE = "/tmp/orchestra.log";

/**
 * The most recent `bootErr` reasons, so a bootstrap failure can report what actually
 * went wrong instead of only its own summary.
 *
 * The log file above is replayed into the event feed by the *worker*, which never
 * starts when bootstrap throws — and the sandbox is deleted the moment the job is
 * marked Failed. So for precisely the failures worth debugging, the detail that
 * explains them was written down and then destroyed with the sandbox. One job
 * reported "repository preparation failed — cannot run agent without git" while the
 * line above it in the discarded file read "Remote branch main not found in upstream
 * origin"; recovering that took catching a live sandbox in the ~45s before deletion.
 */
const recentErrors: string[] = [];
const MAX_RECENT_ERRORS = 20;

/** The reasons passed to `bootErr` this run, oldest first. */
export function recentBootErrors(): string[] {
  return [...recentErrors];
}

/** Truncate the bootstrap log file at startup (matches `: > "$LOG_FILE"`). */
export function initBootstrapLog(): void {
  recentErrors.length = 0;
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
  recentErrors.push(msg);
  if (recentErrors.length > MAX_RECENT_ERRORS) recentErrors.shift();
}
