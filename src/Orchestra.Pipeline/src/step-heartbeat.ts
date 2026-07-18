/**
 * Long-running step heartbeat: keeps sandbox active during lengthy operations.
 *
 * Issue: Long-running validation steps (e.g. `docker-api`, large builds) can
 * trigger idle-suspend mid-step on cloud sandboxes, causing job timeouts.
 *
 * Solution: Emit heartbeat events periodically during step execution to signal
 * ongoing activity and prevent idle-suspend thresholds.
 */

export interface HeartbeatConfig {
  /** Interval between heartbeats in milliseconds. Default: 30 seconds. */
  intervalMs?: number;
  /** Only emit heartbeats for steps longer than this threshold (ms). Default: 10 seconds. */
  minDurationMs?: number;
}

const DEFAULT_HEARTBEAT_INTERVAL_MS = 30 * 1000; // 30 seconds
const DEFAULT_MIN_DURATION_MS = 10 * 1000; // 10 seconds

export class StepHeartbeat {
  private intervalHandle?: NodeJS.Timeout;
  private lastHeartbeatMs: number = 0;
  private intervalMs: number;
  private minDurationMs: number;

  constructor(
    private onHeartbeat: (elapsedMs: number) => void,
    config?: HeartbeatConfig,
  ) {
    this.intervalMs = config?.intervalMs ?? DEFAULT_HEARTBEAT_INTERVAL_MS;
    this.minDurationMs = config?.minDurationMs ?? DEFAULT_MIN_DURATION_MS;
  }

  /**
   * Start the heartbeat timer. Call this when a step starts executing.
   */
  start(): void {
    this.lastHeartbeatMs = performance.now();
    this.intervalHandle = setInterval(() => {
      const elapsedMs = Math.round(performance.now() - this.lastHeartbeatMs);
      // Only emit if we've exceeded the minimum duration threshold
      if (elapsedMs >= this.minDurationMs) {
        this.onHeartbeat(elapsedMs);
      }
    }, this.intervalMs);
    this.intervalHandle.unref();
  }

  /**
   * Stop the heartbeat timer. Call this when a step completes.
   */
  stop(): void {
    if (this.intervalHandle) {
      clearInterval(this.intervalHandle);
      this.intervalHandle = undefined;
    }
  }
}
