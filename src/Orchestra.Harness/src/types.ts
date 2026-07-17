import type { Message, ModelInfo, ModelProvider, SessionMemory } from "@orchestra/agent";

export type { Message, SessionMemory };

export type HarnessMode = "interactive" | "autonomous";

/** Where the harness runs — selects system-prompt profile and client wiring. */
export type HarnessRuntime = "worker" | "local-tui";

export interface HarnessRateLimitConfig {
  maxRetries: number;
  baseDelayMs: number;
  maxDelayMs: number;
  onRateLimited?: (info: { attempt: number; delayMs: number; error: string }) => void | Promise<void>;
}

export interface HarnessConfig {
  mode: HarnessMode;
  cwd: string;
  scratchDir: string;
  scriptScratchDir: string;
  initialPrompt: string;
  requestedModel?: string;
  promptTimeoutMs: number;
  idleTimeoutMs: number;
  waitingHumanTimeoutMs: number;
  autonomousIdleMs: number;
  autoContinueMax: number;
  /** Per-turn tool loop cap passed to @orchestra/agent (default 80). */
  maxSteps?: number;
  /** Autonomous retries when a turn hits maxSteps (default 3). */
  stepLimitContinueMax?: number;
  rateLimit: HarnessRateLimitConfig;
  jobId?: string;
  taskId?: string;
  orcaAvailable?: boolean;
  /** Max wall-clock runtime for the harness loop (0 = no limit). */
  maxRuntimeMs?: number;
  /** Restored agent history when resuming a persisted session. */
  resumeHistory?: Message[];
  /** Last turn id from persisted events (resume). */
  resumeTurnId?: number;
  /** Whether the resumed session was waiting for human input. */
  resumeNeedsHuman?: boolean;
  /** Restored rolling memory when resuming a persisted session. */
  resumeMemory?: SessionMemory;
  /** Runtime profile (default: worker). */
  runtime?: HarnessRuntime;
  /** Multi-repo checkout manifest (empty/omitted = single-repo cwd). */
  repos?: HarnessRepo[];
}

/** One repo of a multi-repo checkout, rendered into the agent's prompt. */
export interface HarnessRepo {
  name: string;
  dir: string;
  branch: string;
  description?: string;
}

export interface SessionStats {
  orcaTaskCreates: number;
  orcaRuns: number;
  filesWritten: number;
  scratchFilesWritten: number;
  turnCount: number;
}

export interface TurnOutcome {
  needsHuman: boolean;
  reason: string | null;
  source: "hitl" | "token" | "none";
}

export type AssistantMessage = Message;

/** Harness-level event emitted to sinks (agent events + harness metadata). */
export type HarnessEvent =
  | { type: "harness.started"; model: string; promptLength: number; timestamp: number }
  | { type: "harness.resumed"; model: string; restoredMessages: number; timestamp: number }
  | { type: "harness.model_changed"; model: string; timestamp: number }
  | { type: "harness.stopped"; reason: string; success: boolean; timestamp: number }
  | { type: "harness.error"; error: string; timestamp: number }
  | { type: "harness.auto_continue"; attempt: number; reason: "premature_stop" | "incomplete_deliverable" | "step_limit"; stats: SessionStats; timestamp: number }
  | { type: "harness.follow_up"; textLength: number; timestamp: number }
  | { type: "harness.prompt_timeout"; label: string; timeoutMs: number; timestamp: number }
  | { type: "harness.rate_limited"; attempt: number; delayMs: number; error: string; timestamp: number }
  | { type: "user.message"; content: string; origin?: string; autoContinue?: boolean; timestamp: number }
  | { type: "turn_start"; turnId: number; timestamp: number }
  | { type: "turn_end"; turnId: number; timestamp: number }
  | { type: "message_update"; turnId: number; assistantMessageEvent: { type: "text_delta"; delta: string }; message?: { role: string; model?: string } }
  | { type: "tool_execution_start"; turnId: number; toolCallId: string; toolName: string; args: Record<string, unknown>; timestamp: number }
  | { type: "tool_execution_update"; toolCallId: string; toolName: string; partialResult: string }
  | { type: "tool_execution_end"; turnId: number; toolCallId: string; toolName: string; result: string; isError: boolean; timestamp: number }
  | { type: "message_end"; turnId: number; message: Message }
  | { type: "agent_end"; turnCount: number; messageCount: number; needsHuman: boolean; autonomousExit: boolean; prematureStop: boolean; hitStepLimit?: boolean; reason: string | null; source: string; hasError: boolean; error?: string }
  | { type: "context_compose"; turnId: number; recentIncludedCount: number; thresholdUsed: number; estimatedInputTokens: number; contextWindow: number; timestamp: number }
  | { type: "context_compress_start"; turnId: number; timestamp: number }
  | { type: "context_compress_end"; turnId: number; newSummaryLength: number; messagesFolded: number; timestamp: number }
  | { type: "context_retry"; turnId: number; reason: "length" | "context_error"; attempt: number; maxAttempts: number; timestamp: number }
  | { type: "agent.memory_snapshot"; turnId: number; memory: SessionMemory; timestamp: number };

/** A queued follow-up. `origin` attributes the message to a client ("web", "tui") for multi-client sessions. */
export interface FollowUpMessage {
  text: string;
  origin?: string;
}

export interface FollowUpSource {
  waitForFollowUp(ms: number): Promise<string | FollowUpMessage | null>;
  enqueue(text: string): void;
  /** Unblock idle waiters without enqueueing (optional — local TUI). */
  cancel?(): void;
}

export interface HarnessSink {
  emit(event: HarnessEvent): Promise<void>;
}

export interface HarnessCallbacks {
  onAgentEnd?: (info: { needsHuman: boolean; prematureStop: boolean }) => void | Promise<void>;
  onLog?: (message: string) => void;
  onError?: (message: string, err?: unknown) => void;
}

export interface AgentHarnessOptions {
  followUp: FollowUpSource;
  sink: HarnessSink;
  callbacks?: HarnessCallbacks;
  /** Inject a deterministic provider for behavioral tests (skips live Foundry). */
  modelProvider?: ModelProvider;
  /** Model used with `modelProvider` (defaults to provider's first listed model). */
  model?: ModelInfo;
}
