/**
 * WorkerContext — single owner of the worker's mutable runtime state plus the
 * cross-cutting logging/emit surface. Constructed once in worker.ts and threaded
 * into the stateful modules (service-bus, stream-throttle, hitl, git-handoff).
 *
 * Replaces the module-level globals that the original worker.mjs relied on.
 */

import { existsSync, readFileSync } from "node:fs";
import type { ServiceBusClient, ServiceBusSender, ServiceBusReceiver } from "@azure/service-bus";
import type { AgentHarness, FollowUpMessage } from "@orchestra/harness";
import type { Config } from "./config.js";
import { formatLine, redactSecrets } from "./logging.js";
import type { AgentSession, SessionStats } from "./types.js";

const STREAM_FLUSH_MS = 150;

export class WorkerContext {
  readonly cfg: Config;
  readonly startTime = Date.now();
  readonly streamFlushMs = STREAM_FLUSH_MS;

  // ── Service Bus ──
  sbClient?: ServiceBusClient;
  sender?: ServiceBusSender;
  receiver?: ServiceBusReceiver;

  // ── Buffered logs (before SB is ready) ──
  logSenderReady = false;
  pendingLogs: Array<Record<string, unknown>> = [];

  // ── Harness ──
  harness?: AgentHarness;

  /** Stops the job-token renewal loop; set at startup, called during shutdown. */
  stopTokenRenewal?: () => void;

  // ── Follow-up queue ──
  followUpQueue: FollowUpMessage[] = [];
  idleWake: (() => void) | null = null;

  // ── Pending prompt directives (mid-session repo adds, etc.) ──
  // Prepended to the next turn's follow-up so the agent learns about
  // out-of-band changes (web-portal-agent.md Phase W5).
  pendingDirectives: string[] = [];

  // ── Git ──
  lastPushedCommitSha: string | null = null;

  // ── Shutdown ──
  shuttingDown = false;
  shutdownReason: string | null = null;
  shutdownSuccess = true;

  // ── In-session validation retry (validation-retry.ts) ──
  /** Result of the last validation run against the current quiescent repo state; cleared when a new turn starts. */
  lastValidation: import("./pipeline-pre-push.js").PrePushValidationResult | null = null;
  validationAttempts = 0;
  /** Set from onAgentEnd — when true, the agent asked for a human; don't inject fix prompts. */
  lastNeedsHuman = false;

  // ── Handoff summary (populated from harness events via git-handoff) ──
  bestAssistantText = "";
  stats: SessionStats = {
    orcaTaskCreates: 0,
    orcaRuns: 0,
    filesWritten: 0,
    scratchFilesWritten: 0,
    turnCount: 0,
  };

  constructor(cfg: Config) {
    this.cfg = cfg;
  }

  // ── Logging / emit ───────────────────────────────────────────────────────

  /** Publish an event to the job-events queue (or stdout-only when SB disabled). */
  async emit(eventType: string, data: unknown): Promise<void> {
    const payload = {
      jobId: this.cfg.jobId,
      eventType,
      data: typeof data === "string" ? data : JSON.stringify(data),
    };
    if (
      eventType !== "agent_log" &&
      eventType !== "message_update" &&
      eventType !== "tool_execution_update"
    ) {
      console.log(formatLine(this.startTime, `→ emit: ${eventType}`));
    }
    if (!this.sender) return;
    try {
      await this.sender.sendMessages({
        body: JSON.stringify(payload),
        applicationProperties: { jobId: this.cfg.jobId, eventType },
      });
    } catch (err) {
      this.logError(`SB publish failed for ${eventType}`, err);
    }
  }

  private async emitLog(line: string, level: "info" | "error" = "info"): Promise<void> {
    const payload = {
      type: "agent_log",
      message: redactSecrets(line),
      level,
      timestamp: Date.now(),
    };
    if (!this.logSenderReady) {
      this.pendingLogs.push(payload);
      return;
    }
    await this.emit("agent_log", payload);
  }

  log(msg: string, ...args: unknown[]): void {
    const line = formatLine(this.startTime, msg, ...args);
    console.log(line);
    void this.emitLog(line);
  }

  logError(msg: string, err?: unknown): void {
    const e = err as { message?: string; stack?: string } | undefined;
    const line = redactSecrets(formatLine(this.startTime, `ERROR: ${msg}`, e?.message ?? err ?? ""));
    console.error(line);
    if (e?.stack) console.error(redactSecrets(e.stack));
    void this.emitLog(line, "error");
  }

  async flushPendingLogs(): Promise<void> {
    this.logSenderReady = true;
    for (const payload of this.pendingLogs) await this.emit("agent_log", payload);
    this.pendingLogs.length = 0;
  }

  /** Replay entrypoint logs captured to /tmp/orchestra.log into the event feed. */
  async emitEntrypointLogs(): Promise<void> {
    const logFile = "/tmp/orchestra.log";
    if (!existsSync(logFile)) return;
    const seen = new Set<string>();
    for (const line of readFileSync(logFile, "utf8").split("\n")) {
      if (!line.trim() || seen.has(line)) continue;
      seen.add(line);
      await this.emit("agent_log", {
        type: "agent_log",
        message: redactSecrets(line),
        level: "info",
        source: "entrypoint",
        timestamp: Date.now(),
      });
    }
  }
}
