import { describe, expect, test, beforeEach, afterEach } from "bun:test";
import { execSync } from "node:child_process";
import { gitCommitTool } from "./git-commit.js";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

describe("gitCommitTool", () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = mkdtempSync("/tmp/git-commit-test-");
    // Initialize a git repo
    execSync("git init", { cwd: tmpDir, stdio: ["pipe", "pipe", "pipe"] });
    execSync("git config user.email test@example.com", { cwd: tmpDir, stdio: ["pipe", "pipe", "pipe"] });
    execSync("git config user.name Test", { cwd: tmpDir, stdio: ["pipe", "pipe", "pipe"] });
  });

  afterEach(() => {
    if (tmpDir) {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test("returns error when not in a git repository", async () => {
    const result = await gitCommitTool.execute(
      { message: "test commit" },
      { cwd: "/tmp", toolCallId: "t1", signal: AbortSignal.timeout(30_000) },
    );
    expect(result.isError).toBe(true);
    expect(result.content).toContain("not in a git repository");
  });

  test("returns error when there are no changes to commit", async () => {
    const result = await gitCommitTool.execute(
      { message: "test commit" },
      { cwd: tmpDir, toolCallId: "t1", signal: AbortSignal.timeout(30_000) },
    );
    expect(result.isError).toBe(false);
    expect(result.content).toContain("No changes to commit");
  });

  test("commits staged changes with a simple message", async () => {
    // Create and stage a file
    writeFileSync(join(tmpDir, "test.txt"), "hello world");
    execSync("git add test.txt", { cwd: tmpDir, stdio: ["pipe", "pipe", "pipe"] });

    const result = await gitCommitTool.execute(
      { message: "Add test file" },
      { cwd: tmpDir, toolCallId: "t1", signal: AbortSignal.timeout(30_000) },
    );

    expect(result.isError).toBe(false);
    expect(result.content).toContain("Commit created:");
    expect(result.content).toContain("Add test file");

    // Verify the commit was created
    const log = execSync("git log --oneline", { cwd: tmpDir, encoding: "utf8" });
    expect(log).toContain("Add test file");
  });

  test("commits with a multi-line message (subject + body)", async () => {
    // Create and stage a file
    writeFileSync(join(tmpDir, "test.txt"), "hello world");
    execSync("git add test.txt", { cwd: tmpDir, stdio: ["pipe", "pipe", "pipe"] });

    const message = "Add test file\n\nThis is a test commit with a body";
    const result = await gitCommitTool.execute(
      { message },
      { cwd: tmpDir, toolCallId: "t1", signal: AbortSignal.timeout(30_000) },
    );

    expect(result.isError).toBe(false);
    expect(result.content).toContain("Commit created:");
    expect(result.content).toContain("Add test file");

    // Verify the commit was created with the body
    const fullLog = execSync("git log -1 --format=%B", { cwd: tmpDir, encoding: "utf8" });
    expect(fullLog).toContain("Add test file");
    expect(fullLog).toContain("This is a test commit with a body");
  });

  test("handles special characters in commit message safely", async () => {
    // Create and stage a file
    writeFileSync(join(tmpDir, "test.txt"), "hello world");
    execSync("git add test.txt", { cwd: tmpDir, stdio: ["pipe", "pipe", "pipe"] });

    const message = 'Fix: "quoted" and $variable issues';
    const result = await gitCommitTool.execute(
      { message },
      { cwd: tmpDir, toolCallId: "t1", signal: AbortSignal.timeout(30_000) },
    );

    expect(result.isError).toBe(false);

    // Verify the commit was created and message is intact
    const log = execSync("git log -1 --format=%s", { cwd: tmpDir, encoding: "utf8" });
    expect(log).toContain("Fix:");
  });

  test("returns error when message is empty", async () => {
    const result = await gitCommitTool.execute(
      { message: "" },
      { cwd: tmpDir, toolCallId: "t1", signal: AbortSignal.timeout(30_000) },
    );
    expect(result.isError).toBe(true);
    expect(result.content).toContain("Error: message is required");
  });
});
