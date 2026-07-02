export class RateLimitError extends Error {
  readonly retryAfterMs: number | null;
  constructor(message: string, retryAfterMs: number | null) {
    super(message);
    this.name = "RateLimitError";
    this.retryAfterMs = retryAfterMs;
  }
}

export class ProviderHttpError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = "ProviderHttpError";
    this.status = status;
  }
}

/** Parse a Retry-After header (seconds, or an HTTP-date per RFC 7231) into milliseconds. */
export function parseRetryAfterMs(header: string | null): number | null {
  if (!header) return null;
  const seconds = Number(header);
  if (!Number.isNaN(seconds)) return Math.max(0, seconds * 1000);
  const dateMs = Date.parse(header);
  if (!Number.isNaN(dateMs)) return Math.max(0, dateMs - Date.now());
  return null;
}

export interface RateLimitDelayOptions {
  retryAfterMs: number | null;
  attempt: number;
  baseDelayMs: number;
  maxDelayMs: number;
}

/**
 * Compute how long to wait before retrying a 429. Prefers Retry-After, then
 * exponential backoff. Adds ~2% plus 1–2s so we retry slightly after the window
 * clears instead of racing the limit reset.
 */
export function computeRateLimitDelayMs(opts: RateLimitDelayOptions): number {
  const base =
    opts.retryAfterMs ??
    Math.min(opts.baseDelayMs * 2 ** Math.max(0, opts.attempt - 1), opts.maxDelayMs);
  const percentBuffer = Math.ceil(base * 0.02);
  const fixedBufferMs = 1500;
  return base + percentBuffer + fixedBufferMs;
}
