/**
 * Wake-up and keepalive of the products that Orchestra calls (docs/design/orchestra-6.md section 9.2). In 5.1.0 that
 * is Sand's control plane. Sand and Orchestra scale to zero (Azure Container Apps, HTTP scaling on the ingress, 300 s
 * cooldown), and Orchestra's own timers and outbound calls do not keep Sand awake. A copy of Agent Plane's rule
 * (agentplane src/wake.ts), not an import (platform ADR 0008: no shared code at run time):
 *
 * - Start: when the process starts, one round of pings at once. A cold start of Orchestra means that a person just
 *   opened it, or that an agent or Sand called it.
 * - Wake: the first activity after a quiet time (no round in the last `intervalMs`) sends a round at once.
 * - Keepalive: every `intervalMs`, a round if the last activity is at most `idleMs` old, or a run is live (a dispatch
 *   `requested` or `active` with a change in the last `runMs`). Else nothing, and the products scale to zero after
 *   their cooldown.
 *
 * Activity is an authenticated request of a person (app.ts `onActivity`). A round is one `GET <url>/healthz` to each
 * configured target: no auth, no body, never an error for the caller. A ping does not count as activity. Each round
 * is written to `wake_state` (best effort: a store that cannot write now does not stop the pings).
 */
import type { Db } from "./db.ts";

export interface WakeTarget {
  /** A short name for the log and `wake_state`, for example "sand". */
  name: string;
  /** The service's base URL; the ping is `GET <url>/healthz`. */
  url: string;
}

export interface WakeOptions {
  targets: WakeTarget[];
  /** The keepalive period, and the quiet time after which an activity sends a round at once. Default 240 s. */
  intervalMs?: number;
  /** How long after the last activity the keepalive goes on. Default 600 s. */
  idleMs?: number;
  /** The most time a ping waits. Default 60 s. */
  timeoutMs?: number;
  /** True while a run is live; it counts as activity at each keepalive. */
  runActive?: () => boolean | Promise<boolean>;
  /** Called after each round (wake_state). Its errors are ignored. */
  onRound?: (results: PingResult[], at: Date) => void | Promise<void>;
  fetch?: (input: string, init: RequestInit) => Promise<Response>;
  now?: () => number;
  log?: (line: string) => void;
}

export type WakeReason = "start" | "activity" | "keepalive";

export interface PingResult {
  name: string;
  status: number | null;
  ms: number;
  error: string | null;
}

/** The pings of Orchestra to the products it calls. `start()` sends the first round and starts the keepalive timer. */
export class Waker {
  readonly intervalMs: number;
  readonly idleMs: number;
  readonly timeoutMs: number;
  private readonly targets: WakeTarget[];
  private readonly fetch: NonNullable<WakeOptions["fetch"]>;
  private readonly now: () => number;
  private readonly log: (line: string) => void;
  private readonly runActive: NonNullable<WakeOptions["runActive"]>;
  private readonly onRound: WakeOptions["onRound"];
  private lastActivity: number | null = null;
  private lastRound: number | null = null;
  private inFlight: Promise<PingResult[]> | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(options: WakeOptions) {
    this.targets = options.targets.map((target) => ({ name: target.name, url: `${target.url.replace(/\/+$/, "")}/healthz` }));
    this.intervalMs = options.intervalMs ?? 240_000;
    this.idleMs = options.idleMs ?? 600_000;
    this.timeoutMs = options.timeoutMs ?? 60_000;
    this.runActive = options.runActive ?? (() => false);
    this.onRound = options.onRound;
    this.fetch = options.fetch ?? ((input, init) => fetch(input, init));
    this.now = options.now ?? Date.now;
    this.log = options.log ?? ((line) => console.error(line));
  }

  /** A person's request. After a quiet time, a round at once (not awaited). */
  activity(): void {
    const now = this.now();
    this.lastActivity = now;
    if (this.lastRound === null || now - this.lastRound >= this.intervalMs) void this.round("activity");
  }

  /** The keepalive: a round if there was activity in the idle window, or a run is live. */
  async tick(): Promise<PingResult[] | null> {
    const now = this.now();
    let run = false;
    try {
      run = await this.runActive();
    } catch {
      // The store is not readable: no live run.
    }
    if (run) this.lastActivity = now;
    if (this.lastActivity === null || now - this.lastActivity > this.idleMs) return null;
    return this.round("keepalive");
  }

  /** One ping to each target. A round in flight is not sent again. */
  round(reason: WakeReason): Promise<PingResult[]> {
    if (this.inFlight) return this.inFlight;
    const at = this.now();
    this.lastRound = at;
    const run = Promise.all(this.targets.map((target) => this.ping(target))).then(async (results) => {
      this.log(`orchestra-control: wake (${reason}): ${results.map(describe).join(", ")}`);
      try {
        await this.onRound?.(results, new Date(at));
      } catch {
        // wake_state is a record for people; the pings go on without it.
      }
      return results;
    });
    this.inFlight = run.finally(() => {
      this.inFlight = null;
    });
    return this.inFlight;
  }

  private async ping(target: WakeTarget): Promise<PingResult> {
    const started = this.now();
    try {
      const response = await this.fetch(target.url, { method: "GET", redirect: "manual", signal: AbortSignal.timeout(this.timeoutMs) });
      await response.body?.cancel().catch(() => undefined);
      return { name: target.name, status: response.status, ms: this.now() - started, error: null };
    } catch (cause) {
      const error = cause instanceof Error ? (cause.name === "TimeoutError" ? "timeout" : cause.message) : String(cause);
      return { name: target.name, status: null, ms: this.now() - started, error: error.slice(0, 200) };
    }
  }

  /** The start round, and the keepalive timer. The timer does not keep the process up. */
  start(): Promise<PingResult[]> {
    const first = this.round("start");
    this.timer = setInterval(() => void this.tick(), this.intervalMs);
    (this.timer as { unref?: () => void }).unref?.();
    return first;
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }
}

function describe(result: PingResult): string {
  return `${result.name} ${result.status ?? result.error} in ${result.ms} ms`;
}

export interface WakeSettings {
  targets: WakeTarget[];
  intervalMs: number;
  idleMs: number;
  timeoutMs: number;
  /** A live run keeps the pings on while its last change is at most this old. Default 1800 s. */
  runMs: number;
}

/**
 * The settings of the pings (config.ts): null when there is nothing to ping or `ORCHESTRA_WAKE=off`; a string is an
 * error for the person. The target is Sand at ORCHESTRA_SAND_URL (set by the deploy from the profile's `sand.url`).
 */
export function wakeSettings(env: Record<string, string | undefined>): WakeSettings | string | null {
  if ((env.ORCHESTRA_WAKE ?? "on").trim().toLowerCase() === "off") return null;
  const targets: WakeTarget[] = [];
  const sand = env.ORCHESTRA_SAND_URL?.trim();
  if (sand) targets.push({ name: "sand", url: sand });
  for (const target of targets) {
    let url: URL;
    try {
      url = new URL(target.url);
    } catch {
      return `the URL of ${target.name} is not valid`;
    }
    if (url.protocol !== "https:" && url.protocol !== "http:") return `the URL of ${target.name} must be http or https`;
  }
  if (targets.length === 0) return null;
  const seconds = (name: string, fallback: number): number | string => {
    const raw = env[name];
    if (raw === undefined || raw === "") return fallback * 1000;
    const value = Number(raw);
    if (!Number.isFinite(value) || value <= 0) return `${name} must be a number of seconds, more than 0`;
    return value * 1000;
  };
  const intervalMs = seconds("ORCHESTRA_WAKE_INTERVAL_SECONDS", 240);
  const idleMs = seconds("ORCHESTRA_WAKE_IDLE_SECONDS", 600);
  const timeoutMs = seconds("ORCHESTRA_WAKE_TIMEOUT_SECONDS", 60);
  const runMs = seconds("ORCHESTRA_WAKE_RUN_SECONDS", 1800);
  for (const value of [intervalMs, idleMs, timeoutMs, runMs]) if (typeof value === "string") return value;
  return { targets, intervalMs: intervalMs as number, idleMs: idleMs as number, timeoutMs: timeoutMs as number, runMs: runMs as number };
}

/** True when a dispatch is `requested` or `active` and changed in the last `withinMs` (a live run). */
export async function hasLiveDispatch(db: Db, withinMs: number, now = new Date()): Promise<boolean> {
  const since = new Date(now.getTime() - withinMs).toISOString();
  return (await db.get("SELECT 1 AS n FROM dispatches WHERE state IN ('requested', 'active') AND updated_at >= ? LIMIT 1", since)) !== null;
}

/** Write a round to `wake_state`: the ping time, and the time of the last answer below 500. */
export async function recordWake(db: Db, results: readonly PingResult[], at: Date): Promise<void> {
  const when = at.toISOString();
  await db.tx(async (tx) => {
    for (const result of results) {
      const ok = result.status !== null && result.status < 500 ? when : null;
      await tx.run(
        `INSERT INTO wake_state (product, last_ping_at, last_ok_at) VALUES (?, ?, ?)
         ON CONFLICT (product) DO UPDATE SET last_ping_at = excluded.last_ping_at,
           last_ok_at = COALESCE(excluded.last_ok_at, wake_state.last_ok_at)`,
        result.name, when, ok,
      );
    }
  });
}
