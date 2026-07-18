import { describe, expect, test } from "bun:test";
import { summarizeCommitSubject } from "./commit";
import type { TranscriptState } from "@orchestra/agent-client";

describe("summarizeCommitSubject", () => {
  test("uses last assistant line", () => {
    const state: TranscriptState = {
      messages: [
        { role: "user", content: "Do thing", timestamp: Date.now(), id: "1" },
        { role: "assistant", content: "Implement foo\nMore", timestamp: Date.now(), id: "2" },
      ],
      status: "idle",
      currentTurnId: 0,
    };

    expect(summarizeCommitSubject({ transcript: state, sessionGoal: "" })).toContain("Implement foo");
  });
});
