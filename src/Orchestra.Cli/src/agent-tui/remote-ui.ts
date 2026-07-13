import type { HarnessStatus, RemoteConnectionPhase } from "@orchestra/agent-client";

/** Remote session is creating the job or waiting for the sandbox/worker. */
export function isRemoteConnecting(phase: RemoteConnectionPhase | null | undefined): boolean {
  return phase === "creating" || phase === "provisioning";
}

/** Whether the TUI input box should accept messages (not slash commands). */
export function remoteInputEnabled(
  phase: RemoteConnectionPhase | null | undefined,
  status: HarnessStatus,
): boolean {
  if (!phase) return true;
  if (isRemoteConnecting(phase) || phase === "ended") return false;
  if (phase === "unstarted") return true;
  return (
    status === "idle" ||
    status === "needs_human" ||
    status === "stopped" ||
    status === "running"
  );
}

/** Slash commands allowed while the remote handshake is still in progress. */
export function remoteCommandAllowed(
  phase: RemoteConnectionPhase | null | undefined,
  command: string,
): boolean {
  if (!phase || !isRemoteConnecting(phase)) return true;
  return command === "help" || command === "exit";
}

export const REMOTE_CONNECTING_HINT = "Still connecting — wait for the remote session to start (Ctrl+C to cancel).";
