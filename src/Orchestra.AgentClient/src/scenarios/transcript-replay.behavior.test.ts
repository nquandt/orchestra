/**
 * @behavior agent-client/transcript-from-events
 * Spec: spec/behaviors/agent-client/transcript-from-events.md
 */
import { describe, expect, test } from "bun:test";
import { applyHarnessEvents } from "../event-reducer.js";
import type { HarnessEvent } from "@orchestra/harness";
import { loadHarnessScenarioSync } from "../../../../tests/behaviors/helpers.ts";

describe("behavior: agent-client/transcript-from-events", () => {
  test("replays greeting harness scenario into transcript state", () => {
    const events = loadHarnessScenarioSync("greeting") as HarnessEvent[];
    const state = applyHarnessEvents(events);

    expect(state.messages.some((m) => m.role === "assistant" && m.content.includes("Hello!"))).toBe(true);
    expect(state.currentTurnId).toBe(1);
    expect(state.status).toBe("idle");
  });
});
