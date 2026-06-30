/**
 * Pure logging/redaction helpers. Stateful log emission (buffering, Service Bus
 * delivery) lives on WorkerContext in context.ts.
 */

/** Strip userinfo from https git URLs so PATs are never double-embedded. */
export function stripGitCredentials(url: string): string {
  return String(url).replace(/^https:\/\/[^@/]+@/i, "https://");
}

/** Redact common secret token shapes from any text before it leaves the worker. */
export function redactSecrets(text: unknown): string {
  if (text == null) return text as unknown as string;
  return String(text)
    .replace(/github_pat_[A-Za-z0-9_]+/g, "github_pat_[REDACTED]")
    .replace(/ghp_[A-Za-z0-9]+/g, "ghp_[REDACTED]")
    .replace(/gho_[A-Za-z0-9]+/g, "gho_[REDACTED]")
    .replace(/https:\/\/x-access-token:[^@\s/]+@/gi, "https://x-access-token:[REDACTED]@")
    .replace(/https:\/\/pat:[^@\s/]+@/gi, "https://pat:[REDACTED]@");
}

/** Format a "[worker +Ns] msg ..." line relative to startTime. */
export function formatLine(startTime: number, msg: string, ...args: unknown[]): string {
  const elapsed = ((Date.now() - startTime) / 1000).toFixed(1);
  const extra = args.length
    ? " " + args.map((a) => (typeof a === "string" ? a : JSON.stringify(a))).join(" ")
    : "";
  return `[worker +${elapsed}s] ${msg}${extra}`;
}
