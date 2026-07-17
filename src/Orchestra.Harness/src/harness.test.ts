import { describe, expect, test } from "bun:test";
import { detectNeedsHuman, stripNeedsHumanToken, classifyTurnOutcome } from "../src/turn-outcome.js";
import { announcedMoreWork, shouldAutoContinuePrompt, buildStepLimitContinueMessage } from "../src/deliverables.js";
import type { HarnessConfig, SessionStats } from "../src/types.js";

const baseCfg: HarnessConfig = {
  mode: "autonomous",
  cwd: "/workspace",
  scratchDir: "/workspace/.orchestra",
  scriptScratchDir: "/workspace/.orchestra/scripts",
  initialPrompt: "create orca tasks for each chapter",
  promptTimeoutMs: 60_000,
  idleTimeoutMs: 300_000,
  waitingHumanTimeoutMs: 86_400_000,
  autonomousIdleMs: 5_000,
  autoContinueMax: 3,
  rateLimit: { maxRetries: 3, baseDelayMs: 1000, maxDelayMs: 5000 },
};

describe("turn-outcome", () => {
  test("detects NEEDS_HUMAN token", () => {
    const r = detectNeedsHuman("I am blocked.\n[[[ORCHESTRA:NEEDS_HUMAN:need approval]]]");
    expect(r.needsHuman).toBe(true);
    expect(r.reason).toBe("need approval");
  });

  test("strips NEEDS_HUMAN token from display text", () => {
    expect(stripNeedsHumanToken("done [[[ORCHESTRA:NEEDS_HUMAN]]]")).toBe("done");
  });

  test("classifyTurnOutcome returns none when no token", () => {
    const o = classifyTurnOutcome({
      lastAssistantText: "All done.",
      pendingHitlCount: 0,
      agentEndMessages: undefined,
    });
    expect(o.needsHuman).toBe(false);
    expect(o.source).toBe("none");
  });
});

describe("deliverables", () => {
  test("announcedMoreWork detects continuation phrases", () => {
    expect(announcedMoreWork("Let me also check the tests next.")).toBe(true);
    expect(announcedMoreWork("Done.")).toBe(false);
  });

  test("shouldAutoContinuePrompt when orca tasks requested but none created", () => {
    const stats: SessionStats = {
      orcaTaskCreates: 0,
      orcaRuns: 0,
      filesWritten: 0,
      scratchFilesWritten: 0,
      turnCount: 1,
    };
    const ctx = {
      cfg: baseCfg,
      stats,
      lastAssistantText: "I will create tasks",
      lastTurnNeedsHuman: false,
    };
    expect(shouldAutoContinuePrompt(ctx, baseCfg.initialPrompt)).toBe(true);
  });

  test("shouldAutoContinuePrompt false in interactive mode", () => {
    const stats: SessionStats = {
      orcaTaskCreates: 0,
      orcaRuns: 0,
      filesWritten: 0,
      scratchFilesWritten: 0,
      turnCount: 1,
    };
    const ctx = {
      cfg: { ...baseCfg, mode: "interactive" as const },
      stats,
      lastAssistantText: "",
      lastTurnNeedsHuman: false,
    };
    expect(shouldAutoContinuePrompt(ctx, baseCfg.initialPrompt)).toBe(false);
  });

  test("buildStepLimitContinueMessage steers write tools and continuation", () => {
    const msg = buildStepLimitContinueMessage(baseCfg, "refactor App.css", 80);
    expect(msg).toContain("tool step limit (80 steps)");
    expect(msg).toContain("write or edit");
    expect(msg).toContain("refactor App.css");
    expect(msg).toContain("avoid awk/sed");
  });
});
