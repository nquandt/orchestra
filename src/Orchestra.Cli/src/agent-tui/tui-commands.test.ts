import { describe, expect, test } from "bun:test";
import { resolveTuiAlias } from "./tui-commands.js";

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

describe("dispatchTuiCommand remote gating", () => {
  test("blocks slash commands while connecting", async () => {
    const { dispatchTuiCommand } = await import("./tui-commands.js");
    const { REMOTE_CONNECTING_HINT } = await import("./remote-ui.js");
    let error = "";
    await dispatchTuiCommand("/pr", {
      sessionRef: { current: null },
      sessionIdRef: { current: null },
      runtime: { exit: () => {} },
      remotePhase: "provisioning",
      setInput: () => {},
      setError: (value) => {
        error = value ?? "";
      },
      setNotice: () => {},
      setSessionDir: () => {},
      setTranscript: () => {},
      newSession: async () => {},
      refreshTranscript: () => {},
    });
    expect(error).toBe(REMOTE_CONNECTING_HINT);
  });
});

describe("createTuiCommandRegistry", () => {
  test("registers all TUI slash commands", async () => {
    const { createTuiCommandRegistry } = await import("./tui-commands.js");
    const registry = createTuiCommandRegistry();
    const names = registry.listCommands().map((c) => c.name).sort();
    expect(names).toEqual(["commit", "continue", "copy", "exit", "help", "model", "models", "new", "pr", "validate"]);
  });
});
