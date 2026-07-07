import { describe, expect, mock, test } from "bun:test";

const runPipeline = mock(async (opts?: {
  onEvent?: (event: {
    type: string;
    workflow: string;
    context: string;
    stepId?: string;
    run?: string;
    output?: string;
    stream?: string;
    success?: boolean;
    exitCode?: number;
    durationMs?: number;
    failedStep?: string;
  }) => void;
}) => {
  opts?.onEvent?.({
    type: "pipeline.run.start",
    workflow: "validate",
    context: "sandbox",
  });
  opts?.onEvent?.({
    type: "pipeline.step.start",
    workflow: "validate",
    context: "sandbox",
    stepId: "test",
    run: "echo ok",
  });
  opts?.onEvent?.({
    type: "pipeline.step.end",
    workflow: "validate",
    context: "sandbox",
    stepId: "test",
    success: true,
    exitCode: 0,
    durationMs: 1,
  });
  opts?.onEvent?.({
    type: "pipeline.run.end",
    workflow: "validate",
    context: "sandbox",
    success: true,
    durationMs: 1,
  });
  return {
    success: true,
    exitCode: 0,
    workflow: "validate",
    context: "sandbox" as const,
    message: "Validation passed (validate, sandbox)",
  };
});

mock.module("@orchestra/pipeline", () => ({
  runPipeline,
}));

import { createTuiCommandRegistry, resolveTuiAlias, TUI_HELP_TEXT } from "./tui-commands.js";

describe("resolveTuiAlias", () => {
  test("maps copy aliases to variant flags", () => {
    expect(resolveTuiAlias("copys", [])).toEqual({ name: "copy", argv: ["--variant", "simplified"] });
    expect(resolveTuiAlias("copya", [])).toEqual({ name: "copy", argv: ["--variant", "full"] });
  });

  test("maps commit aliases to force and quick flags", () => {
    expect(resolveTuiAlias("commitf", [])).toEqual({ name: "commit", argv: ["--force"] });
    expect(resolveTuiAlias("commita", [])).toEqual({ name: "commit", argv: ["--force"] });
    expect(resolveTuiAlias("commitq", [])).toEqual({ name: "commit", argv: ["--quick"] });
    expect(resolveTuiAlias("commitfq", [])).toEqual({ name: "commit", argv: ["--force", "--quick"] });
  });

  test("passes through unknown commands", () => {
    expect(resolveTuiAlias("model", ["gpt-5"])).toEqual({ name: "model", argv: ["gpt-5"] });
  });
});

describe("createTuiCommandRegistry", () => {
  const registry = createTuiCommandRegistry();

  test("registers all TUI slash commands", () => {
    const names = registry.listCommands().map((c) => c.name).sort();
    expect(names).toEqual(["commit", "continue", "copy", "exit", "help", "model", "models", "new", "reload", "validate"]);
  });

  test("dispatches /help", async () => {
    let notice = "";
    const deps = {
      sessionRef: { current: null },
      sessionIdRef: { current: null },
      runtime: { exit: () => {} },
      setInput: () => {},
      setError: () => {},
      setNotice: (v: string | null) => {
        notice = v ?? "";
      },
      setSessionDir: () => {},
      setTranscript: () => {},
      newSession: async () => {},
      refreshTranscript: () => {},
    };

    const result = await registry.dispatch("/help", deps, { resolveAlias: resolveTuiAlias });
    expect(result).toBe("handled");
    expect(notice).toBe(TUI_HELP_TEXT);
  });

  test("returns not_a_command for regular chat input", async () => {
    const deps = {
      sessionRef: { current: null },
      sessionIdRef: { current: null },
      runtime: { exit: () => {} },
      setInput: () => {},
      setError: () => {},
      setNotice: () => {},
      setSessionDir: () => {},
      setTranscript: () => {},
      newSession: async () => {},
      refreshTranscript: () => {},
    };
    expect(await registry.dispatch("implement the feature", deps, { resolveAlias: resolveTuiAlias })).toBe(
      "not_a_command",
    );
  });

  test("parses quoted /model args", async () => {
    let notice = "";
    const deps = {
      sessionRef: {
        current: {
          setModel: async (id: string) => `OpenAI/${id}`,
        } as unknown as import("@orchestra/agent-client").RunnableSession,
      },
      sessionIdRef: { current: null },
      runtime: { exit: () => {} },
      setInput: () => {},
      setError: () => {},
      setNotice: (v: string | null) => {
        notice = v ?? "";
      },
      setSessionDir: () => {},
      setTranscript: () => {},
      newSession: async () => {},
      refreshTranscript: () => {},
    };

    const result = await registry.dispatch('/model "my deployment"', deps, { resolveAlias: resolveTuiAlias });
    expect(result).toBe("handled");
    expect(notice).toBe("Switched to OpenAI/my deployment");
  });

  test("dispatches /validate", async () => {
    let notice = "";
    let error = "";
    let transcript: import("@orchestra/agent-client").TranscriptState = {
      messages: [],
      status: "idle",
      currentTurnId: 0,
    };
    const deps = {
      sessionRef: { current: null },
      sessionIdRef: { current: null },
      runtime: { exit: () => {} },
      cwd: process.cwd(),
      setInput: () => {},
      setError: (v: string | null) => {
        error = v ?? "";
      },
      setNotice: (v: string | null) => {
        notice = v ?? "";
      },
      setSessionDir: () => {},
      setTranscript: (
        value:
          | import("@orchestra/agent-client").TranscriptState
          | ((
              prev: import("@orchestra/agent-client").TranscriptState,
            ) => import("@orchestra/agent-client").TranscriptState),
      ) => {
        transcript = typeof value === "function" ? value(transcript) : value;
      },
      newSession: async () => {},
      refreshTranscript: () => {},
    };

    const result = await registry.dispatch("/validate", deps, { resolveAlias: resolveTuiAlias });
    expect(result).toBe("handled");
    expect(error).toBe("");
    expect(notice).toBe("Validation passed (validate, sandbox)");
    expect(runPipeline).toHaveBeenCalled();
    expect(transcript.messages.some((message) => message.content.includes("▶ test: echo ok"))).toBe(true);
    expect(transcript.messages.some((message) => message.content.includes("validate passed"))).toBe(true);
  });

  test("dispatches /validate failure into agent session", async () => {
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

    let notice = "";
    let submitted = "";
    const deps = {
      sessionRef: {
        current: {
          submitFollowUp: async (text: string) => {
            submitted = text;
          },
          getTranscript: () => ({ messages: [], status: "idle" as const, currentTurnId: 0 }),
        } as unknown as import("@orchestra/agent-client").RunnableSession,
      },
      sessionIdRef: { current: null },
      runtime: { exit: () => {} },
      prompt: "Fix compile errors",
      cwd: process.cwd(),
      setInput: () => {},
      setError: () => {},
      setNotice: (v: string | null) => {
        notice = v ?? "";
      },
      setSessionDir: () => {},
      setTranscript: () => {},
      newSession: async () => {},
      refreshTranscript: () => {},
    };

    const result = await registry.dispatch("/validate", deps, { resolveAlias: resolveTuiAlias });
    expect(result).toBe("handled");
    expect(notice).toBe("Validation failed — sent resolve prompt to agent");
    expect(submitted).toContain("Fix compile errors");
    expect(submitted).toContain("CS1002");
    expect(submitted).toContain("Failed step: build");
  });
});
