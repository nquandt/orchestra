import { describe, expect, test } from "bun:test";
import { ScriptedProvider } from "./scripted-provider.js";
import { TEST_MODEL } from "./test-model.js";

describe("ScriptedProvider", () => {
  test("returns scripted text on first turn", async () => {
    const provider = new ScriptedProvider([{ text: "Hello from script." }]);
    const models = await provider.listModels();
    expect(models[0]?.id).toBe(TEST_MODEL.id);

    const assistant = await provider.streamTurn(
      TEST_MODEL,
      "",
      [],
      [],
      () => {},
    );
    expect(assistant.content).toEqual([{ type: "text", text: "Hello from script." }]);
    expect(assistant.stopReason).toBe("stop");
    expect(provider.calls).toBe(1);
  });

  test("emits toolUse stop reason when script includes tool calls", async () => {
    const provider = new ScriptedProvider([
      { toolCalls: [{ name: "grep", arguments: { pattern: "foo" } }] },
    ]);
    const assistant = await provider.streamTurn(TEST_MODEL, "", [], [], () => {});
    expect(assistant.stopReason).toBe("toolUse");
    expect(assistant.content.some((b) => b.type === "toolCall")).toBe(true);
  });

  test("reset allows replaying the script", async () => {
    const provider = new ScriptedProvider([{ text: "once" }]);
    await provider.streamTurn(TEST_MODEL, "", [], [], () => {});
    provider.reset();
    const assistant = await provider.streamTurn(TEST_MODEL, "", [], [], () => {});
    expect(assistant.content).toEqual([{ type: "text", text: "once" }]);
  });
});
