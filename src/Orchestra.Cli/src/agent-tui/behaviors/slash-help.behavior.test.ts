/**
 * @behavior tui/slash-help
 * Spec: spec/behaviors/tui/slash-help.md
 */
import "./_setup.js";
import { describe, expect, test } from "bun:test";
import { createTuiCommandRegistry, resolveTuiAlias, TUI_HELP_TEXT } from "../tui-commands.js";
import { createTuiTestHarness } from "./_tui-deps.js";

describe("behavior: tui/slash-help", () => {
  test("/help shows the command reference in the notice area", async () => {
    const registry = createTuiCommandRegistry();
    const harness = createTuiTestHarness();

    const result = await registry.dispatch("/help", harness.deps, { resolveAlias: resolveTuiAlias });

    expect(result).toBe("handled");
    expect(harness.getNotice()).toBe(TUI_HELP_TEXT);
    expect(harness.getError()).toBe("");
  });

  test("plain chat input is not treated as a slash command", async () => {
    const registry = createTuiCommandRegistry();
    const harness = createTuiTestHarness();

    const result = await registry.dispatch("implement the feature", harness.deps, {
      resolveAlias: resolveTuiAlias,
    });

    expect(result).toBe("not_a_command");
  });
});
