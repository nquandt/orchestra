import { describe, expect, test } from "bun:test";
import { buildContinuePrompt, extractContinuationHint, isVagueFollowUp } from "./continue-prompt.js";

describe("isVagueFollowUp", () => {
  test("detects short continuations", () => {
    expect(isVagueFollowUp("yes lets continue")).toBe(true);
    expect(isVagueFollowUp("continue")).toBe(true);
    expect(isVagueFollowUp("ok!")).toBe(true);
  });

  test("does not flag specific instructions", () => {
    expect(isVagueFollowUp("migrate the TUI slash commands to the registry")).toBe(false);
  });
});

describe("extractContinuationHint", () => {
  test("pulls lines that mention remaining work", () => {
    const text = [
      "Done with parser.",
      "",
      "If you want, I can continue by refactoring App.tsx to use the shared registry.",
    ].join("\n");
    expect(extractContinuationHint(text)).toContain("shared registry");
  });
});

describe("buildContinuePrompt", () => {
  test("includes session goal and hint", () => {
    const prompt = buildContinuePrompt({
      sessionGoal: "Migrate TUI slash commands to /command args pattern",
      lastAssistantText: "I can continue by adding tests for command-parser.ts.",
    });
    expect(prompt).toContain("Migrate TUI slash commands");
    expect(prompt).toContain("command-parser.ts");
    expect(prompt).toContain("Do NOT start unrelated");
  });
});
