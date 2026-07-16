import type { PipelineEvent } from "@orchestra/pipeline";
import type { ValidateRunReport, ValidateStepReport } from "@orchestra/agent-client";
import type { TranscriptState } from "@orchestra/agent-client";
import type { RunPipelineResult } from "@orchestra/pipeline";
import type { TuiCommandDeps } from "./tui-commands.js";

export class ValidateTuiLogger {
  private seq = 0;
  private activeOutputId: string | null = null;
  private activeStepId: string | null = null;
  private workflow = "validate";
  private context = "sandbox";
  private readonly steps = new Map<string, ValidateStepReport>();

  constructor(private readonly setTranscript: TuiCommandDeps["setTranscript"]) {}

  private nextId(prefix: string): string {
    this.seq += 1;
    return `${prefix}-${this.seq}`;
  }

  begin(): void {
    this.push("validate · starting…");
  }

  log(content: string, opts?: { logLevel?: "info" | "error" }): void {
    this.push(content, opts);
  }

  private currentStep(): ValidateStepReport | undefined {
    return this.activeStepId ? this.steps.get(this.activeStepId) : undefined;
  }

  private ensureStep(stepId: string, run: string): ValidateStepReport {
    const existing = this.steps.get(stepId);
    if (existing) return existing;
    const created: ValidateStepReport = {
      id: stepId,
      run,
      success: true,
      output: "",
    };
    this.steps.set(stepId, created);
    return created;
  }

  private push(content: string, opts?: { logLevel?: "info" | "error" }): void {
    this.setTranscript((prev) => ({
      ...prev,
      messages: [
        ...prev.messages,
        {
          id: this.nextId("validate"),
          role: "log",
          content,
          timestamp: Date.now(),
          logLevel: opts?.logLevel ?? "info",
        },
      ],
    }));
  }

  private appendOutput(line: string): void {
    const step = this.currentStep();
    if (step) {
      step.output = step.output ? `${step.output}\n${line}` : line;
    }

    if (!this.activeOutputId) {
      const id = this.nextId("validate-out");
      this.activeOutputId = id;
      this.setTranscript((prev) => ({
        ...prev,
        messages: [
          ...prev.messages,
          {
            id,
            role: "log",
            content: line,
            timestamp: Date.now(),
          },
        ],
      }));
      return;
    }

    const outputId = this.activeOutputId;
    this.setTranscript((prev) => ({
      ...prev,
      messages: prev.messages.map((message) =>
        message.id === outputId
          ? { ...message, content: message.content ? `${message.content}\n${line}` : line }
          : message,
      ),
    }));
  }

  handleEvent(event: PipelineEvent): void {
    switch (event.type) {
      case "pipeline.run.start":
        this.workflow = event.workflow;
        this.context = event.context;
        this.push(`validate · workflow ${event.workflow} (${event.context})`);
        break;
      case "pipeline.step.start":
        this.activeStepId = event.stepId ?? null;
        this.activeOutputId = null;
        if (event.stepId) this.ensureStep(event.stepId, event.run ?? "");
        this.push(`▶ ${event.stepId}: ${event.run ?? ""}`);
        break;
      case "pipeline.step.output":
        if (event.output) this.appendOutput(event.output);
        break;
      case "pipeline.step.end":
        if (event.stepId) {
          const step = this.ensureStep(event.stepId, event.run ?? "");
          step.success = event.skippedReason ? true : !!event.success;
          step.exitCode = event.exitCode;
          step.skippedReason = event.skippedReason;
        }
        this.activeOutputId = null;
        this.activeStepId = null;
        if (event.skippedReason) {
          this.push(`○ ${event.stepId} skipped · ${event.skippedReason}`);
          break;
        }
        this.push(
          event.success
            ? `✓ ${event.stepId} (${event.durationMs ?? 0}ms)`
            : `✗ ${event.stepId} exited ${event.exitCode ?? 1}`,
          { logLevel: event.success ? "info" : "error" },
        );
        break;
      case "pipeline.run.end":
        this.push(
          event.success
            ? `validate passed (${event.durationMs ?? 0}ms)`
            : `validate failed at ${event.failedStep ?? "unknown step"}`,
          { logLevel: event.success ? "info" : "error" },
        );
        break;
      case "pipeline.skipped":
        this.push(`validate skipped · ${event.reason ?? "no reason"}`);
        break;
    }
  }

  buildReport(result: RunPipelineResult): ValidateRunReport {
    return {
      workflow: result.workflow,
      context: result.context === "auto" ? this.context : result.context,
      success: result.success,
      failedStep: result.failedStep,
      message: result.message,
      steps: [...this.steps.values()],
    };
  }
}

export function transcriptLogText(state: TranscriptState): string {
  return state.messages
    .filter((message) => message.role === "log")
    .map((message) => message.content)
    .join("\n");
}
