import type { HarnessStatus, RemoteConnectionPhase } from "@orchestra/agent-client";

/** Remote session is creating the job or waiting for the sandbox/worker. */
export function isRemoteConnecting(phase: RemoteConnectionPhase | null | undefined): boolean {
  return phase === "creating" || phase === "provisioning";
}

/** True once the remote worker is streaming events. */
export function isRemoteReady(phase: RemoteConnectionPhase | null | undefined): boolean {
  return phase === "connected";
}

/** Whether the TUI input box should accept messages (not slash commands). */
export function remoteInputEnabled(
  phase: RemoteConnectionPhase | null | undefined,
  status: HarnessStatus,
): boolean {
  if (!phase) return true;
  if (!isRemoteReady(phase)) return false;
  return (
    status === "idle" ||
    status === "needs_human" ||
    status === "stopped" ||
    status === "running"
  );
}

/** Human-readable remote connection state for the TUI header. */
export function remoteConnectionLabel(
  phase: RemoteConnectionPhase | null | undefined,
  jobId?: string | null,
): string {
  switch (phase) {
    case "creating":
      return "connecting to Orchestra…";
    case "provisioning":
      return jobId ? `provisioning sandbox · ${jobId}` : "provisioning sandbox…";
    case "connected":
      return "connected";
    case "ended":
      return "session ended";
    case "unstarted":
      return "disconnected";
    default:
      return "connecting…";
  }
}

/** Slash commands allowed while the remote handshake is still in progress. */
export function remoteCommandAllowed(
  phase: RemoteConnectionPhase | null | undefined,
  command: string,
): boolean {
  if (!phase || isRemoteReady(phase)) return true;
  // /end works even mid-handshake — the session may already exist server-side.
  return command === "help" || command === "exit" || command === "new" || command === "end";
}

/** Printed after the TUI exits without ending the remote session (detach-by-default). */
export function printDetachHint(sessionId: string): void {
  console.log(
    `\nDetached — session ${sessionId} keeps running until its idle timeout.\n` +
      `Reattach: orca agent tui --attach ${sessionId}\n` +
      `End it:   orca session end ${sessionId}\n`,
  );
}

export const REMOTE_CONNECTING_HINT =
  "Remote sandbox is still starting — wait until the status shows connected (Ctrl+C to cancel).";
