import { describe, expect, test } from "bun:test";
import type { TranscriptState } from "@orchestra/agent-client";
import { ValidateTuiLogger, transcriptLogText } from "./validate-tui.js";

function createTranscriptHarness() {
  let transcript: TranscriptState = {
    messages: [],
    status: "idle",
    currentTurnId: 0,
  };
  return {
    getTranscript: () => transcript,
    setTranscript: (value: TranscriptState | ((prev: TranscriptState) => TranscriptState)) => {
      transcript = typeof value === "function" ? value(transcript) : value;
    },
  };
}

describe("ValidateTuiLogger", () => {
  test("streams pipeline events into transcript logs", () => {
    const harness = createTranscriptHarness();
    const logger = new ValidateTuiLogger(harness.setTranscript);

    logger.begin();
    logger.handleEvent({
      type: "pipeline.run.start",
      workflow: "validate",
      context: "sandbox",
    });
    logger.handleEvent({
      type: "pipeline.step.start",
      workflow: "validate",
      context: "sandbox",
      stepId: "build",
      run: "dotnet build",
    });
    logger.handleEvent({
      type: "pipeline.step.output",
      workflow: "validate",
      context: "sandbox",
      stepId: "build",
      stream: "stdout",
      output: "Build succeeded.",
    });
    logger.handleEvent({
      type: "pipeline.step.end",
      workflow: "validate",
      context: "sandbox",
      stepId: "build",
      success: true,
      exitCode: 0,
      durationMs: 42,
    });
    logger.handleEvent({
      type: "pipeline.run.end",
      workflow: "validate",
      context: "sandbox",
      success: true,
      durationMs: 100,
    });

    const text = transcriptLogText(harness.getTranscript());
    expect(text).toContain("validate · starting…");
    expect(text).toContain("workflow validate (sandbox)");
    expect(text).toContain("▶ build: dotnet build");
    expect(text).toContain("Build succeeded.");
    expect(text).toContain("✓ build (42ms)");
    expect(text).toContain("validate passed (100ms)");
  });

  test("builds a failure report with step output", () => {
    const harness = createTranscriptHarness();
    const logger = new ValidateTuiLogger(harness.setTranscript);
    logger.handleEvent({
      type: "pipeline.step.start",
      workflow: "validate",
      context: "sandbox",
      stepId: "build",
      run: "dotnet build",
    });
    logger.handleEvent({
      type: "pipeline.step.output",
      workflow: "validate",
      context: "sandbox",
      stepId: "build",
      stream: "stderr",
      output: "error CS1002",
    });
    logger.handleEvent({
      type: "pipeline.step.end",
      workflow: "validate",
      context: "sandbox",
      stepId: "build",
      success: false,
      exitCode: 1,
      durationMs: 9,
    });

    const report = logger.buildReport({
      success: false,
      exitCode: 1,
      workflow: "validate",
      context: "sandbox",
      failedStep: "build",
      message: 'Workflow "validate" failed at step "build"',
    });

    expect(report.steps[0]?.output).toContain("CS1002");
    expect(report.failedStep).toBe("build");
  });
});
