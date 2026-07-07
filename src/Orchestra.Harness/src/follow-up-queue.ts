import type { FollowUpSource } from "./types.js";

/** In-memory follow-up queue for interactive sessions (TUI, local CLI). */
export class QueueFollowUpSource implements FollowUpSource {
  private queue: string[] = [];
  private idleWake: (() => void) | null = null;

  enqueue(text: string): void {
    this.queue.push(text);
    this.wakeIdleWaiter();
  }

  wakeIdleWaiter(): void {
    if (this.idleWake) {
      const wake = this.idleWake;
      this.idleWake = null;
      wake();
    }
  }

  /** Unblock an idle wait immediately (e.g. on abort/exit). */
  cancel(): void {
    this.wakeIdleWaiter();
  }

  waitForFollowUp(ms: number): Promise<string | null> {
    return new Promise((resolve) => {
      if (this.queue.length > 0) {
        resolve(this.queue.shift() ?? null);
        return;
      }
      const timer = setTimeout(() => {
        this.idleWake = null;
        resolve(null);
      }, ms);
      this.idleWake = () => {
        clearTimeout(timer);
        resolve(this.queue.shift() ?? null);
      };
    });
  }
}
