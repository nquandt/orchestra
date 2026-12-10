/**
 * Reconcile on wake and on read (docs/design/orchestra-6.md section 9.3). Container Apps scales Orchestra on inbound
 * HTTP; its 60 s sweep timer and the Sand event feed stop while it sleeps (zero replicas). So no timer is the only way
 * a state ends:
 *
 * - On wake (the process starts): the item time-outs (work.sweep) and the dispatches (retries, start limits, stops,
 *   and the state of each active dispatch read from Sand) at once.
 * - On read (a person opens the Inbox, a project's work or dispatches): the same, at most once in `minIntervalMs`.
 *   The item time-outs are local and run before the read answers; the Sand part runs in the background (a cold Sand
 *   can need half a minute), and its result shows at the next read.
 *
 * One pass at a time; errors are logged, never given to the reader.
 */
import type { DispatchStore } from "./dispatch.ts";
import type { WorkStore } from "./work.ts";

export type ReconcileReason = "start" | "read";

export interface ReconcilerOptions {
  work: Pick<WorkStore, "sweep">;
  dispatch: Pick<DispatchStore, "reconcile">;
  /** The least time between two reconcile passes on read. Default 15 s. */
  minIntervalMs?: number;
  now?: () => number;
  log?: (line: string) => void;
}

export class Reconciler {
  private readonly minIntervalMs: number;
  private readonly now: () => number;
  private readonly log: (line: string) => void;
  private last: number | null = null;
  private local: Promise<void> | null = null;
  private remote: Promise<void> | null = null;

  constructor(private readonly options: ReconcilerOptions) {
    this.minIntervalMs = options.minIntervalMs ?? 15_000;
    this.now = options.now ?? Date.now;
    this.log = options.log ?? ((line) => console.error(line));
  }

  /** At start: both parts; the promise ends when both have ended. */
  async start(): Promise<void> {
    this.last = this.now();
    await Promise.all([this.sweep("start"), this.dispatches("start")]);
  }

  /** Before a read: the local part is awaited, the Sand part is not. Nothing when the last pass is recent. */
  async read(): Promise<void> {
    const now = this.now();
    if (this.last !== null && now - this.last < this.minIntervalMs) return;
    this.last = now;
    void this.dispatches("read");
    await this.sweep("read");
  }

  private sweep(reason: ReconcileReason): Promise<void> {
    this.local ??= this.options.work.sweep().then(
      (changed) => {
        if (changed > 0 || reason === "start") this.log(`orchestra-control: reconcile (${reason}): ${changed} item time-outs applied`);
      },
      () => this.log(`orchestra-control: reconcile (${reason}): the item sweep failed`),
    ).finally(() => {
      this.local = null;
    });
    return this.local;
  }

  private dispatches(reason: ReconcileReason): Promise<void> {
    this.remote ??= this.options.dispatch.reconcile().then(
      (complete) => {
        if (!complete || reason === "start") this.log(`orchestra-control: reconcile (${reason}): dispatches ${complete ? "checked" : "partly checked (Sand did not answer for each)"}`);
      },
      () => this.log(`orchestra-control: reconcile (${reason}): the dispatch check failed`),
    ).finally(() => {
      this.remote = null;
    });
    return this.remote;
  }
}
