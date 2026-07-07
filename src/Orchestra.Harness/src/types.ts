import type { Message } from "@orchestra/agent";

export type HarnessMode = "interactive" | "autonomous";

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
  rateLimit: HarnessRateLimitConfig;
  jobId?: string;
  taskId?: string;
  orcaAvailable?: boolean;
  /** Max wall-clock runtime for the harness loop (0 = no limit). */
  maxRuntimeMs?: number;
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
  | { type: "harness.model_changed"; model: string; timestamp: number }
  | { type: "harness.stopped"; reason: string; success: boolean; timestamp: number }
  | { type: "harness.error"; error: string; timestamp: number }
  | { type: "harness.auto_continue"; attempt: number; reason: string; stats: SessionStats; timestamp: number }
  | { type: "harness.follow_up"; textLength: number; timestamp: number }
  | { type: "harness.prompt_timeout"; label: string; timeoutMs: number; timestamp: number }
  | { type: "harness.rate_limited"; attempt: number; delayMs: number; error: string; timestamp: number }
  | { type: "user.message"; content: string; autoContinue?: boolean; timestamp: number }
  | { type: "turn_start"; turnId: number; timestamp: number }
  | { type: "turn_end"; turnId: number; timestamp: number }
  | { type: "message_update"; turnId: number; assistantMessageEvent: { type: "text_delta"; delta: string }; message?: { role: string; model?: string } }
  | { type: "tool_execution_start"; turnId: number; toolCallId: string; toolName: string; args: Record<string, unknown>; timestamp: number }
  | { type: "tool_execution_update"; toolCallId: string; toolName: string; partialResult: string }
  | { type: "tool_execution_end"; turnId: number; toolCallId: string; toolName: string; result: string; isError: boolean; timestamp: number }
  | { type: "message_end"; turnId: number; message: Message }
  | { type: "agent_end"; turnCount: number; messageCount: number; needsHuman: boolean; autonomousExit: boolean; prematureStop: boolean; reason: string | null; source: string; hasError: boolean; error?: string };

export interface FollowUpSource {
  waitForFollowUp(ms: number): Promise<string | null>;
  enqueue(text: string): void;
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
}
