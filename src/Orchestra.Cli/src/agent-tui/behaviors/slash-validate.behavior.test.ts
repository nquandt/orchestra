/**
 * @behavior tui/slash-validate
 * Spec: spec/behaviors/tui/slash-validate.md
 */
import "./_setup.js";
import { runPipeline } from "./_setup.js";
import { describe, expect, test } from "bun:test";
import { createTuiCommandRegistry, resolveTuiAlias } from "../tui-commands.js";
import { createTuiTestHarness, withActiveSession } from "./_tui-deps.js";

describe("behavior: tui/slash-validate", () => {
  const registry = createTuiCommandRegistry();

  test("success streams pipeline output into transcript and shows pass notice", async () => {
    const harness = createTuiTestHarness();

    const result = await registry.dispatch("/validate", harness.deps, { resolveAlias: resolveTuiAlias });

    expect(result).toBe("handled");
    expect(harness.getError()).toBe("");
    expect(harness.getNotice()).toBe("Validation passed (validate, sandbox)");
    expect(runPipeline).toHaveBeenCalled();
    expect(
      harness.getTranscript().messages.some((message) => message.content.includes("▶ test: echo ok")),
    ).toBe(true);
    expect(
      harness.getTranscript().messages.some((message) => message.content.includes("validate passed")),
    ).toBe(true);
  });

  test("failure submits resolve prompt to the active agent session", async () => {
    runPipeline.mockImplementationOnce(async (opts) => {
      opts?.onEvent?.({
        type: "pipeline.run.start",
        workflow: "validate",
        context: "sandbox",
      });
      opts?.onEvent?.({
        type: "pipeline.step.start",
        workflow: "validate",
        context: "sandbox",
        stepId: "build",
        run: "dotnet build",
      });
      opts?.onEvent?.({
        type: "pipeline.step.output",
        workflow: "validate",
        context: "sandbox",
        stepId: "build",
        stream: "stderr",
        output: "error CS1002: ; expected",
      });
      opts?.onEvent?.({
        type: "pipeline.step.end",
        workflow: "validate",
        context: "sandbox",
        stepId: "build",
        success: false,
        exitCode: 1,
        durationMs: 12,
      });
      opts?.onEvent?.({
        type: "pipeline.run.end",
        workflow: "validate",
        context: "sandbox",
        success: false,
        failedStep: "build",
        durationMs: 12,
      });
      return {
        success: false,
        exitCode: 1,
        workflow: "validate",
        context: "sandbox" as const,
        failedStep: "build",
        message: 'Workflow "validate" failed at step "build"',
      };
    });

    let submitted = "";
    const harness = withActiveSession(createTuiTestHarness({ prompt: "Fix compile errors" }), {
      submitFollowUp: async (text: string) => {
        submitted = text;
      },
      getTranscript: () => ({ messages: [], status: "idle", currentTurnId: 0 }),
    });

    const result = await registry.dispatch("/validate", harness.deps, { resolveAlias: resolveTuiAlias });

    expect(result).toBe("handled");
    expect(harness.getNotice()).toBe("Validation failed — sent resolve prompt to agent");
    expect(submitted).toContain("Fix compile errors");
    expect(submitted).toContain("CS1002");
    expect(submitted).toContain("Failed step: build");
  });

  test("failure without active session shows error only", async () => {
    runPipeline.mockImplementationOnce(async () => ({
      success: false,
      exitCode: 1,
      workflow: "validate",
      context: "sandbox" as const,
      failedStep: "build",
      message: 'Workflow "validate" failed at step "build"',
    }));

    const harness = createTuiTestHarness();

    await registry.dispatch("/validate", harness.deps, { resolveAlias: resolveTuiAlias });

    expect(harness.getNotice()).toBe("Validation failed — no active session to auto-resolve");
  });
});
