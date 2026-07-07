import { describe, expect, test } from "bun:test";
import { applyHarnessEvents } from "../src/event-reducer.js";
import type { HarnessEvent } from "@orchestra/harness";

describe("event-reducer", () => {
  test("builds transcript from turn events", () => {
    const events: HarnessEvent[] = [
      { type: "harness.started", model: "openai/gpt-5.4-nano", promptLength: 10, timestamp: 1 },
      { type: "turn_start", turnId: 1, timestamp: 2 },
      {
        type: "message_update",
        turnId: 1,
        assistantMessageEvent: { type: "text_delta", delta: "Hello" },
      },
      { type: "turn_end", turnId: 1, timestamp: 3 },
      { type: "agent_end", turnCount: 1, messageCount: 1, needsHuman: false, autonomousExit: false, prematureStop: false, reason: null, source: "none", hasError: false },
    ];
    const state = applyHarnessEvents(events);
    expect(state.messages.some((m) => m.role === "assistant" && m.content.includes("Hello"))).toBe(true);
    expect(state.currentTurnId).toBe(1);
  });

  test("sets needs_human status on agent_end", () => {
    const events: HarnessEvent[] = [
      { type: "agent_end", turnCount: 1, messageCount: 1, needsHuman: true, autonomousExit: false, prematureStop: false, reason: "blocked", source: "token", hasError: false },
    ];
    const state = applyHarnessEvents(events);
    expect(state.status).toBe("needs_human");
  });
});
