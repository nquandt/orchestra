import { describe, expect, test } from "bun:test";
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
      setTranscript: () => {},
      newSession: async () => {},
      refreshTranscript: () => {},
    };

    const result = await registry.dispatch("/validate", deps, { resolveAlias: resolveTuiAlias });
    expect(result).toBe("handled");
    expect(notice).toBe("");
    expect(error).toContain("@orchestra/pipeline runner is not implemented yet");
  });
});
