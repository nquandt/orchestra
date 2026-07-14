import type { WorkerContext } from "./context.js";
import type { FollowUpMessage, FollowUpSource, HarnessEvent, HarnessSink } from "@orchestra/harness";
import { wakeIdleWaiter } from "./hitl.js";

/** Service Bus follow-up source backed by WorkerContext queue. */
export class SbFollowUpSource implements FollowUpSource {
  constructor(private readonly ctx: WorkerContext) {}

  enqueue(text: string): void {
    this.ctx.followUpQueue.push({ text });
    wakeIdleWaiter(this.ctx);
  }

  waitForFollowUp(ms: number): Promise<FollowUpMessage | null> {
    return new Promise((resolve) => {
      if (this.ctx.followUpQueue.length > 0) {
        resolve(this.ctx.followUpQueue.shift() ?? null);
        return;
      }
      const timer = setTimeout(() => {
        this.ctx.idleWake = null;
        resolve(null);
      }, ms);
      this.ctx.idleWake = () => {
        clearTimeout(timer);
        resolve(this.ctx.followUpQueue.shift() ?? null);
      };
    });
  }
}

/** Maps harness events to worker Service Bus emissions. */
export class SbHarnessSink implements HarnessSink {
  constructor(private readonly ctx: WorkerContext) {}

  async emit(event: HarnessEvent): Promise<void> {
    const jobId = this.ctx.cfg.jobId;
    switch (event.type) {
      case "harness.started":
        await this.ctx.emit("worker.started", {
          type: "worker.started",
          jobId,
          promptLength: event.promptLength,
          model: event.model,
        });
        break;
      case "harness.stopped":
        // Handled by gracefulShutdown in worker adapter
        break;
      case "harness.error":
        await this.ctx.emit("worker.error", {
          type: "worker.error",
          jobId,
          error: event.error,
        });
        break;
      case "harness.auto_continue":
        await this.ctx.emit("worker.auto_continue", {
          type: "worker.auto_continue",
          jobId,
          attempt: event.attempt,
          reason: event.reason,
          stats: event.stats,
        });
        break;
      case "harness.follow_up":
        await this.ctx.emit("worker.follow_up", {
          type: "worker.follow_up",
          jobId,
          textLength: event.textLength,
        });
        break;
      case "harness.prompt_timeout":
        await this.ctx.emit("worker.prompt_timeout", {
          type: "worker.prompt_timeout",
          jobId,
          label: event.label,
          timeoutMs: event.timeoutMs,
        });
        break;
      case "harness.rate_limited":
        await this.ctx.emit("worker.rate_limited", {
          type: "worker.rate_limited",
          jobId,
          attempt: event.attempt,
          delayMs: event.delayMs,
          error: event.error,
        });
        break;
      default:
        if (event.type === "agent_end") {
          this.ctx.stats.turnCount = event.turnCount;
        }
        await this.ctx.emit(event.type, event);
        break;
    }
  }
}
