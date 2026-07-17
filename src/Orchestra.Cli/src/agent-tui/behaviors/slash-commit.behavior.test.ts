/**
 * @behavior tui/slash-commit
 * Spec: spec/behaviors/tui/slash-commit.md
 */
import "./_setup.js";
import { runPipeline } from "./_setup.js";
import { describe, expect, mock, test } from "bun:test";
import { createTuiTestHarness, withActiveSession } from "./_tui-deps.js";

const commitFromTui = mock(async () => ({
  sha: "deadbeef1234567890abcdef",
  message: "[orchestra] Stream commit output in TUI\n\nShows validation logs and final message.",
}));

mock.module("../commit.js", () => ({
  regenerateApiContractIfConfigured: async () => ({ success: true }),
  runCommitPreflightValidation: async (opts?: {
    cwd?: string;
    onEvent?: (event: {
      type: string;
      workflow: string;
      context: string;
      stepId?: string;
      run?: string;
      output?: string;
      success?: boolean;
      exitCode?: number;
      durationMs?: number;
      failedStep?: string;
    }) => void;
  }) => {
    const result = await runPipeline(opts);
    if (result.success) {
      return { success: true, message: result.message ?? "Validation passed" };
    }
    return {
      success: false,
      message:
        result.message ??
        `Validation failed${result.failedStep ? ` at ${result.failedStep}` : ""} (exit ${result.exitCode})`,
    };
  },
  commitFromTui,
}));

const { createTuiCommandRegistry, resolveTuiAlias } = await import("../tui-commands.js");

describe("behavior: tui/slash-commit", () => {
  const registry = createTuiCommandRegistry();

  test("streams validation output and final commit message into transcript", async () => {
    const harness = withActiveSession(createTuiTestHarness(), {
      getTranscript: () => ({ messages: [], status: "idle", currentTurnId: 0 }),
    });

    const result = await registry.dispatch("/commit", harness.deps, { resolveAlias: resolveTuiAlias });

    expect(result).toBe("handled");
    expect(harness.getError()).toBe("");
    expect(harness.getNotice()).toBe("Committed · deadbeef1234");
    expect(runPipeline).toHaveBeenCalled();
    expect(commitFromTui).toHaveBeenCalled();

    const logs = harness
      .getTranscript()
      .messages.filter((message) => message.role === "log")
      .map((message) => message.content);

    expect(logs.some((line) => line.includes("commit · preflight validation"))).toBe(true);
    expect(logs.some((line) => line.includes("▶ test: echo ok"))).toBe(true);
    expect(logs.some((line) => line.includes("validate passed"))).toBe(true);
    expect(logs.some((line) => line.includes("commit · generating message"))).toBe(true);
    expect(logs.some((line) => line.includes("commit · deadbeef1234"))).toBe(true);
    expect(logs.some((line) => line.includes("[orchestra] Stream commit output in TUI"))).toBe(true);
    expect(logs.some((line) => line.includes("Shows validation logs and final message."))).toBe(true);
  });

  test("no-validate skips pipeline preflight for interactive human input", async () => {
    commitFromTui.mockClear();
    runPipeline.mockClear();

    const harness = withActiveSession(
      createTuiTestHarness({ interactiveHuman: true }),
      {
        getTranscript: () => ({ messages: [], status: "idle", currentTurnId: 0 }),
      },
    );

    const result = await registry.dispatch("/commit no-validate", harness.deps, {
      resolveAlias: resolveTuiAlias,
    });

    expect(result).toBe("handled");
    expect(runPipeline).not.toHaveBeenCalled();
    expect(commitFromTui).toHaveBeenCalled();
    expect(harness.getError()).toBe("");
    expect(harness.getNotice()).toBe("Committed · deadbeef1234");
    expect(
      harness
        .getTranscript()
        .messages.some((message) => message.content.includes("skipping preflight validation")),
    ).toBe(true);
  });

  test("no-validate is ignored without interactiveHuman (validation still runs)", async () => {
    commitFromTui.mockClear();
    runPipeline.mockClear();

    const harness = withActiveSession(createTuiTestHarness(), {
      getTranscript: () => ({ messages: [], status: "idle", currentTurnId: 0 }),
    });

    const result = await registry.dispatch("/commit no-validate", harness.deps, {
      resolveAlias: resolveTuiAlias,
    });

    expect(result).toBe("handled");
    expect(runPipeline).toHaveBeenCalled();
    expect(commitFromTui).toHaveBeenCalled();
  });

  test("validation failure blocks commit and streams stderr into transcript", async () => {
    commitFromTui.mockClear();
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

    const harness = withActiveSession(createTuiTestHarness(), {
      getTranscript: () => ({ messages: [], status: "idle", currentTurnId: 0 }),
    });

    const result = await registry.dispatch("/commit", harness.deps, { resolveAlias: resolveTuiAlias });

    expect(result).toBe("handled");
    expect(commitFromTui).not.toHaveBeenCalled();
    expect(harness.getError()).toBe('Workflow "validate" failed at step "build"');
    expect(
      harness
        .getTranscript()
        .messages.some((message) => message.content.includes("validate failed at build")),
    ).toBe(true);
  });
});
