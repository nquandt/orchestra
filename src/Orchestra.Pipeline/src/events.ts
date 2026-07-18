export type PipelineEventType =
  | "pipeline.run.start"
  | "pipeline.run.end"
  | "pipeline.step.start"
  | "pipeline.step.output"
  | "pipeline.step.end"
  | "pipeline.step.heartbeat"
  | "pipeline.skipped"
  | "pipeline.discovered";

export interface PipelineEvent {
  type: PipelineEventType;
  workflow: string;
  context: string;
  trigger?: string;
  executor?: string;
  stepId?: string;
  run?: string;
  success?: boolean;
  exitCode?: number;
  durationMs?: number;
  skippedReason?: string;
  reason?: string;
  failedStep?: string;
  stream?: "stdout" | "stderr";
  output?: string;
  /** Elapsed duration in milliseconds for heartbeat events (signals ongoing activity). */
  elapsedMs?: number;
}

export type PipelineEventHandler = (event: PipelineEvent) => void;

export function emitPipelineEvent(handler: PipelineEventHandler | undefined, event: PipelineEvent): void {
  handler?.(event);
}
