import { describe, expect, test } from "bun:test";
import { summarizeCommitSubject } from "./commit";
import type { TranscriptState } from "@orchestra/agent-client";

describe("summarizeCommitSubject", () => {
  test("uses last assistant line", () => {
    const state = {
      messages: [
        { role: "user", content: "Do thing", timestamp: Date.now(), id: "1" },
        { role: "assistant", content: "Implement foo\nMore", timestamp: Date.now(), id: "2" },
      ],
    } satisfies TranscriptState;

    expect(summarizeCommitSubject({ transcript: state, sessionGoal: "" })).toContain("Implement foo");
  });
});
