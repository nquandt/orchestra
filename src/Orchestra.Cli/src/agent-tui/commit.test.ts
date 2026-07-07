import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { execSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TranscriptState } from "@orchestra/agent-client";
import { commitWithQuickMessage, formatDiffStat, summarizeCommitSubject } from "./commit.js";

/** Cursor/agent sandboxes block writing `.git/` — skip integration tests there. */
function gitInitWorksInTempDir(): boolean {
  const dir = mkdtempSync(join(tmpdir(), "orca-commit-probe-"));
  try {
    execSync("git init -q --template=", { cwd: dir, stdio: ["pipe", "pipe", "ignore"] });
    return true;
  } catch {
    return false;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const gitIntegration = gitInitWorksInTempDir();

const emptyTranscript: TranscriptState = { messages: [], status: "idle", currentTurnId: 0 };

describe("summarizeCommitSubject", () => {
  test("uses assistant and user lines when present", () => {
    const transcript: TranscriptState = {
      ...emptyTranscript,
      messages: [
        { id: "1", role: "user", content: "Fix the grep fallback", timestamp: 1 },
        { id: "2", role: "assistant", content: "Added ripgrep detection.\nMore detail here.", timestamp: 2 },
      ],
    };

    expect(summarizeCommitSubject({ transcript })).toBe("Added ripgrep detection. · Fix the grep fallback");
  });

  test("falls back to session goal and changed files", () => {
    const transcript: TranscriptState = {
      ...emptyTranscript,
      messages: [
        {
          id: "1",
          role: "tool",
          content: "ok",
          toolName: "write",
          toolArgs: JSON.stringify({ path: "src/foo.ts" }),
          timestamp: 1,
        },
      ],
    };

    expect(
      summarizeCommitSubject({
        transcript,
        sessionGoal: "Implement context compression",
        changedFiles: ["src/foo.ts", "src/bar.ts"],
      }),
    ).toBe("Implement context compression · foo.ts, bar.ts");
  });

  test("uses tool paths when git file list is unavailable", () => {
    const transcript: TranscriptState = {
      ...emptyTranscript,
      messages: [
        {
          id: "1",
          role: "tool",
          content: "ok",
          toolName: "edit",
          toolArgs: JSON.stringify({ path: "src/Orchestra.Agent/src/loop.ts" }),
          timestamp: 1,
        },
      ],
    };

    expect(summarizeCommitSubject({ transcript })).toBe("loop.ts");
  });
});

describe("formatDiffStat", () => {
  test("compresses whitespace", () => {
    expect(formatDiffStat(" src/a.ts | 10 +++++\n 1 file changed, 10 insertions(+)")).toBe(
      "src/a.ts | 10 +++++ 1 file changed, 10 insertions(+)",
    );
  });
});

describe("commitWithQuickMessage", () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "orca-commit-"));
    execSync("git init -q --template=", { cwd: dir });
    execSync('git config user.email "test@example.com"', { cwd: dir });
    execSync('git config user.name "Test User"', { cwd: dir });
    // Contributors with global commit signing would otherwise hang on a pinentry prompt.
    execSync("git config commit.gpgsign false", { cwd: dir });
    writeFileSync(join(dir, "README.md"), "hello\n");
    execSync("git add README.md", { cwd: dir });
    execSync('git commit -m "init"', { cwd: dir });
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  test.skipIf(!gitIntegration)("includes diff stat after staging", async () => {
    writeFileSync(join(dir, "feature.ts"), "export const x = 1;\n");

    const { message } = await commitWithQuickMessage({
      transcript: emptyTranscript,
      sessionGoal: "Add feature module",
      cwd: dir,
      force: true,
    });

    expect(message).toContain("[orchestra]");
    expect(message).toContain("Add feature module");
    expect(message).toContain("feature.ts");
    expect(message).toMatch(/1 file changed/i);
    expect(message).not.toBe("[orchestra] Update from orchestration");
  });

  test.skipIf(!gitIntegration)("throws when there are no changes", async () => {
    await expect(
      commitWithQuickMessage({
        transcript: emptyTranscript,
        cwd: dir,
        force: true,
      }),
    ).rejects.toThrow("No changes to commit");
  });
});
