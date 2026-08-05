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
    expect(names).toEqual(["commit", "continue", "copy", "end", "exit", "help", "mode", "model", "models", "new", "pr", "validate"]);
  });
});

describe("/exit detach vs /end", () => {
  function makeDeps(session: Record<string, unknown>) {
    let exited = false;
    const deps = {
      sessionRef: { current: session as never },
      sessionIdRef: { current: null },
      runtime: {
        exit: () => {
          exited = true;
        },
      },
      remotePhase: "connected" as const,
      setInput: () => {},
      setError: () => {},
      setNotice: () => {},
      setSessionDir: () => {},
      setTranscript: () => {},
      newSession: async () => {},
      refreshTranscript: () => {},
    };
    return { deps, exited: () => exited };
  }

  test("/exit detaches remote sessions (dispose, never abort)", async () => {
    const { dispatchTuiCommand } = await import("./tui-commands.js");
    const calls: string[] = [];
    const session = {
      mode: "remote",
      jobId: "job42",
      abort: async () => calls.push("abort"),
      dispose: () => calls.push("dispose"),
    };
    const { deps, exited } = makeDeps(session);
    await dispatchTuiCommand("/exit", deps as never);
    expect(calls).toEqual(["dispose"]);
    expect(exited()).toBe(true);
  });

  test("/exit still aborts local sessions", async () => {
    const { dispatchTuiCommand } = await import("./tui-commands.js");
    const calls: string[] = [];
    const session = {
      mode: "local",
      abort: async () => calls.push("abort"),
      dispose: () => calls.push("dispose"),
    };
    const { deps } = makeDeps(session);
    await dispatchTuiCommand("/exit", deps as never);
    expect(calls).toEqual(["abort", "dispose"]);
  });

  test("/end aborts the remote session and exits", async () => {
    const { dispatchTuiCommand } = await import("./tui-commands.js");
    const calls: string[] = [];
    const session = {
      mode: "remote",
      jobId: "job42",
      abort: async () => calls.push("abort"),
      dispose: () => calls.push("dispose"),
    };
    const { deps, exited } = makeDeps(session);
    await dispatchTuiCommand("/end", deps as never);
    expect(calls).toEqual(["abort", "dispose"]);
    expect(exited()).toBe(true);
  });
});
