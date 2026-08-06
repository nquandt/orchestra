import type { Subprocess } from "bun";

/**
 * Kill a detached process group by PID, not just the process handle.
 *
 * A `bash -c` command spawned with `detached: true` is a process-group leader (POSIX
 * `setsid`), so a command that forks its own children (`npm start` -> `vite`) leaves them
 * in the *same* group. Killing only the handle would leave those children running, still
 * holding stdout/stderr open — see `bash.ts`'s own timeout-handling comment for the
 * session this was found in (a `npm start` call whose 10s timeout never returned control).
 *
 * Shared by the synchronous timeout path in `bash.ts` and the background-task registry's
 * kill/cleanup paths in `background-bash.ts`, so there's exactly one place that knows how
 * to actually stop one of these processes.
 */
export function killProcessGroup(proc: Subprocess, signal: number | NodeJS.Signals = "SIGKILL"): void {
  try {
    process.kill(-proc.pid, signal);
  } catch {
    /* group already gone */
  }
  try {
    proc.kill(signal);
  } catch {
    /* already gone */
  }
}
