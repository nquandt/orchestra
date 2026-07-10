/**
 * @behavior tui/slash-model
 * Spec: spec/behaviors/tui/slash-model.md
 */
import "./_setup.js";
import { describe, expect, test } from "bun:test";
import { createTuiCommandRegistry, resolveTuiAlias } from "../tui-commands.js";
import { createTuiTestHarness, withActiveSession } from "./_tui-deps.js";

describe("behavior: tui/slash-model", () => {
  test("/model switches deployment on the active session", async () => {
    const registry = createTuiCommandRegistry();
    let switched = "";
    const harness = withActiveSession(createTuiTestHarness(), {
      setModel: async (id: string) => {
        switched = id;
        return `OpenAI/${id}`;
      },
    });

    const result = await registry.dispatch('/model "my-deployment"', harness.deps, {
      resolveAlias: resolveTuiAlias,
    });

    expect(result).toBe("handled");
    expect(switched).toBe("my-deployment");
    expect(harness.getNotice()).toBe("Switched to OpenAI/my-deployment");
  });

  test("/model updates the active model state for future sessions", async () => {
    const registry = createTuiCommandRegistry();
    let activeModel: string | undefined = "initial-model";
    let switched = "";
    const harness = withActiveSession(createTuiTestHarness(), {
      setModel: async (id: string) => {
        switched = id;
        return `OpenAI/${id}`;
      },
    });
    harness.deps.setActiveModel = (model) => {
      activeModel = model;
    };

    const result = await registry.dispatch('/model "new-deployment"', harness.deps, {
      resolveAlias: resolveTuiAlias,
    });

    expect(result).toBe("handled");
    expect(switched).toBe("new-deployment");
    expect(activeModel).toBe("new-deployment");
    expect(harness.getNotice()).toBe("Switched to OpenAI/new-deployment");
  });

  test("/model without args shows usage", async () => {
    const registry = createTuiCommandRegistry();
    const harness = withActiveSession(createTuiTestHarness(), {
      setModel: async (id: string) => `OpenAI/${id}`,
    });

    await registry.dispatch("/model", harness.deps, { resolveAlias: resolveTuiAlias });

    expect(harness.getNotice()).toContain("Usage: /model");
  });
});
