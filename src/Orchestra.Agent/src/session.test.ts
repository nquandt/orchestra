import { describe, expect, test } from "bun:test";
import { createSession } from "./session.js";
import { ScriptedProvider } from "./provider/scripted-provider.js";
import { TEST_MODEL } from "./provider/test-model.js";
import type { Message } from "./types.js";

describe("AgentSession.resetContext", () => {
  test("the next prompt() composes only the new message, not what came before", async () => {
    const provider = new ScriptedProvider([
      { text: "investigating" },
      { text: "still investigating" },
      { text: "ok, building" },
    ]);
    const session = createSession({ cwd: process.cwd(), model: TEST_MODEL, client: provider });

    await session.prompt("look into the bug");
    await session.prompt("what did you find");

    session.resetContext();
    await session.prompt("Execute the following plan:\n\n1. Fix it");

    // Only the one new message reached the model — none of the plan-mode back-and-forth.
    const lastMessages = provider.lastMessages as Message[];
    expect(lastMessages).toEqual([
      { role: "user", content: "Execute the following plan:\n\n1. Fix it" },
    ]);
  });

  test("a second turn after the reset still excludes everything before it", async () => {
    const provider = new ScriptedProvider([
      { text: "pre-reset work" },
      { text: "post-reset turn one" },
      { text: "post-reset turn two" },
    ]);
    const session = createSession({ cwd: process.cwd(), model: TEST_MODEL, client: provider });

    await session.prompt("investigate");
    session.resetContext();
    await session.prompt("Execute the following plan:\n\n1. Do it");
    await session.prompt("continue");

    const lastMessages = provider.lastMessages as Message[];
    const texts = lastMessages.filter((m) => m.role === "user").map((m) => m.content);
    expect(texts).not.toContain("investigate");
    expect(texts).toContain("Execute the following plan:\n\n1. Do it");
    expect(texts).toContain("continue");
  });
});
