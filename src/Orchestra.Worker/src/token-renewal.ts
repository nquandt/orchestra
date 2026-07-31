/**
 * Job-bound agent token renewal (spec/openspecs/access-control.md — "Agent tokens > Renewal").
 *
 * The worker holds a token with a 1-hour TTL. Short lifetimes collide with detached remote
 * sessions, which idle for hours with no client attached — hence self-renewal.
 *
 * The short TTL is not a tax, it is the revocation mechanism: renewal RE-RESOLVES capabilities from
 * the current agent identity server-side, so revoking a capability or disabling an identity takes
 * effect on every running job within one TTL, with no revocation list anywhere.
 *
 * Renewal is refused once the job is terminal or past its idle deadline. That refusal is not an
 * error to retry around — it means the session was already dead by the reaper's own rules, and the
 * sandbox should be torn down rather than resurrected.
 */

/** Renew when this much of the remaining lifetime is left, so a failure has room to retry. */
const RENEW_BEFORE_EXPIRY_MS = 10 * 60 * 1000; // 10 minutes

/** Floor on the polling interval, so a short or malformed TTL cannot spin. */
const MIN_CHECK_INTERVAL_MS = 60 * 1000;

export interface TokenRenewalDeps {
  log: (msg: string) => void;
  logError: (msg: string, err?: unknown) => void;
  /** Called when the server refuses renewal — the job is over. */
  onRefused?: (reason: string) => void;
}

interface RenewResponse {
  token: string;
  expiresAt: string;
  capabilities: string[];
}

/**
 * Computes the delay until the next renewal attempt.
 * Exported for testing: the arithmetic here is what keeps a long session alive.
 */
export function nextCheckDelayMs(expiresAt: Date, now: Date = new Date()): number {
  const remaining = expiresAt.getTime() - now.getTime();
  const untilRenew = remaining - RENEW_BEFORE_EXPIRY_MS;
  return Math.max(untilRenew, MIN_CHECK_INTERVAL_MS);
}

/** True when the token is close enough to expiry that it should be renewed now. */
export function shouldRenew(expiresAt: Date, now: Date = new Date()): boolean {
  return expiresAt.getTime() - now.getTime() <= RENEW_BEFORE_EXPIRY_MS;
}

async function renewOnce(
  apiUrl: string,
  jobId: string,
  currentToken: string,
): Promise<RenewResponse | { refused: string }> {
  const response = await fetch(`${apiUrl}/api/jobs/${jobId}/token`, {
    method: "POST",
    headers: {
      // Renewal presents the current, unexpired token — that is what proves this sandbox is the
      // job it claims to be. There is no other credential involved.
      Authorization: `Bearer ${currentToken}`,
      "Content-Type": "application/json",
    },
  });

  if (response.status === 401 || response.status === 403) {
    return { refused: `${response.status} ${await response.text()}` };
  }
  if (!response.ok) {
    throw new Error(`Token renewal failed: ${response.status} ${await response.text()}`);
  }

  return (await response.json()) as RenewResponse;
}

/**
 * Starts the renewal loop. Returns a stop function.
 *
 * Consumers read `process.env.ORCA_TOKEN` at call time (the orca CLI, git handoff, HITL), so
 * updating the variable in place is what propagates a renewed token to all of them.
 */
export function startTokenRenewal(deps: TokenRenewalDeps): () => void {
  const apiUrl = process.env.ORCA_API_URL;
  const jobId = process.env.ORCA_JOB_ID;
  const expiresAtRaw = process.env.ORCA_TOKEN_EXPIRES_AT;

  if (!apiUrl || !jobId || !process.env.ORCA_TOKEN) {
    // No job-bound token in this sandbox — nothing to renew. Not an error: local and test runs
    // legitimately have no API credential.
    return () => {};
  }

  let expiresAt = expiresAtRaw ? new Date(expiresAtRaw) : null;
  if (!expiresAt || Number.isNaN(expiresAt.getTime())) {
    deps.logError(
      `ORCA_TOKEN_EXPIRES_AT is missing or unparseable ("${expiresAtRaw}") — assuming a 1h TTL from now`,
    );
    expiresAt = new Date(Date.now() + 60 * 60 * 1000);
  }

  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const schedule = (delayMs: number) => {
    if (stopped) return;
    timer = setTimeout(tick, delayMs);
    // Renewal must never be the reason the process stays alive.
    timer.unref?.();
  };

  const tick = async () => {
    if (stopped) return;

    try {
      if (!shouldRenew(expiresAt!)) {
        schedule(nextCheckDelayMs(expiresAt!));
        return;
      }

      const result = await renewOnce(apiUrl, jobId, process.env.ORCA_TOKEN!);

      if ("refused" in result) {
        deps.log(`Job token renewal refused (${result.refused}) — the job is over; not retrying`);
        stopped = true;
        deps.onRefused?.(result.refused);
        return;
      }

      process.env.ORCA_TOKEN = result.token;
      process.env.ORCA_TOKEN_EXPIRES_AT = result.expiresAt;
      expiresAt = new Date(result.expiresAt);

      deps.log(
        `Renewed job token (expires ${result.expiresAt}, capabilities: ${result.capabilities.join(", ") || "none"})`,
      );
      schedule(nextCheckDelayMs(expiresAt));
    } catch (err) {
      // A transient failure still has RENEW_BEFORE_EXPIRY_MS of headroom left, so retry on the
      // floor interval rather than giving up.
      deps.logError("Job token renewal attempt failed; will retry", err);
      schedule(MIN_CHECK_INTERVAL_MS);
    }
  };

  schedule(nextCheckDelayMs(expiresAt));

  return () => {
    stopped = true;
    if (timer) clearTimeout(timer);
  };
}
