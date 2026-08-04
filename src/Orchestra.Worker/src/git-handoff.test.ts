import { describe, expect, test } from "bun:test";
import { autoPushIfEnabled, composeHandoffSummaries, formatChangedFiles } from "./git-handoff.js";

describe("formatChangedFiles", () => {
  test("formats name-status lines as bullets", () => {
    const result = formatChangedFiles("M\tsrc/foo.ts\nA\tsrc/bar.ts\nD\told.ts");
    expect(result).toContain("- Modified `src/foo.ts`");
    expect(result).toContain("- Added `src/bar.ts`");
    expect(result).toContain("- Deleted `old.ts`");
  });
});

describe("composeHandoffSummaries", () => {
  test("builds structured PR body with agent narrative and git facts", () => {
    const { summary, prDescription } = composeHandoffSummaries({
      agentSummary: "Added retry logic to the worker validation gate and updated tests.",
      activitySummary: "1 commit pushed to orchestra/6cd704f3880e",
      taskTitle: "Fix validation retry",
      prDraft: null,
      diffStat: " src/foo.ts | 12 +++++------\n 1 file changed, 8 insertions(+), 4 deletions(-)",
      commitLog: "238160a Add retry logic",
      changedFiles: "M\tsrc/foo.ts",
    });

    expect(summary).toContain("Added retry logic");
    expect(prDescription).toContain("## Summary");
    expect(prDescription).toContain("Added retry logic");
    expect(prDescription).toContain("## What changed");
    expect(prDescription).toContain("Modified `src/foo.ts`");
    expect(prDescription).toContain("## Diff stat");
    expect(prDescription).toContain("## Commits");
    expect(prDescription).toContain("## Test plan");
  });

  test("uses pr.md body when present", () => {
    const { prDescription } = composeHandoffSummaries({
      agentSummary: "ignored when draft exists",
      activitySummary: "1 commit pushed to orchestra/abc",
      taskTitle: null,
      prDraft: { title: "Fix login", body: "## Summary\n- Fixed redirect loop", raw: "" },
      diffStat: null,
      commitLog: null,
      changedFiles: null,
    });

    expect(prDescription).toBe("## Summary\n- Fixed redirect loop");
  });

  test("falls back to task title and git facts when agent text is empty", () => {
    const { summary, prDescription } = composeHandoffSummaries({
      agentSummary: "",
      activitySummary: "2 commits pushed to orchestra/job1",
      taskTitle: "Fix chapter heading slugs",
      prDraft: null,
      diffStat: " 3 files changed",
      commitLog: "abc123 Fix slugs",
      changedFiles: "M\tcontent/ch1.md",
    });

    expect(summary).toContain("Fix chapter heading slugs");
    expect(prDescription).toContain("## Summary\nCompleted: Fix chapter heading slugs");
    expect(prDescription).toContain("Modified `content/ch1.md`");
  });
});

describe("autoPushIfEnabled", () => {
  /** Minimal context: enough for the branch decision, which happens before any git runs. */
  function ctxWith(cfg: { autoPush: boolean; workBranch: string; trunkBranch: string }) {
    const logs: string[] = [];
    return {
      logs,
      ctx: {
        cfg: { ...cfg, repoDir: "/nonexistent-repo", jobId: "job1", repos: [] },
        log: (m: string) => logs.push(m),
        emit: async () => {},
      } as never,
    };
  }

  test("refuses to push to trunk automatically, even when auto-push is on", async () => {
    // Auto-push means "publish my work branch", never "commit straight to main". A session started
    // on trunk works directly on it, so without this the convenience setting quietly turns into
    // pushing to trunk every turn — no branch, no review, no PR.
    const { ctx, logs } = ctxWith({ autoPush: true, workBranch: "main", trunkBranch: "main" });
    await autoPushIfEnabled(ctx, "agent_end");
    expect(logs.join(" | ")).toContain("refusing to push to trunk");
  });

  test("pushes a feature branch when auto-push is on", async () => {
    // Reaches the real push path (and fails on the fake repo dir) rather than being refused —
    // proving the trunk guard is not swallowing ordinary sessions.
    const { ctx, logs } = ctxWith({ autoPush: true, workBranch: "feature/x", trunkBranch: "main" });
    await autoPushIfEnabled(ctx, "agent_end").catch(() => {});
    expect(logs.join(" | ")).not.toContain("refusing to push to trunk");
  });
});
