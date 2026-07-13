import { describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { detectTrunkBranch, runRemotePreflight, stripCredentials } from "./remote-preflight.ts";

function sh(cwd: string, args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
}

function setupRepo(): string {
  const root = mkdtempSync(join(tmpdir(), "preflight-"));
  const origin = join(root, "origin.git");
  execFileSync("git", ["init", "--bare", "--initial-branch=main", origin]);

  const work = join(root, "work");
  execFileSync("git", ["clone", origin, work]);
  sh(work, ["config", "user.email", "t@example.com"]);
  sh(work, ["config", "user.name", "T"]);
  sh(work, ["config", "commit.gpgsign", "false"]);
  sh(work, ["checkout", "-b", "main"]);
  writeFileSync(join(work, "a.txt"), "base\n");
  sh(work, ["add", "-A"]);
  sh(work, ["commit", "-m", "base"]);
  sh(work, ["push", "-u", "origin", "main"]);
  sh(work, ["remote", "set-head", "origin", "main"]);
  return work;
}

describe("runRemotePreflight", () => {
  test("rejects the trunk branch", () => {
    const work = setupRepo();
    expect(() => runRemotePreflight(work)).toThrow(/trunk/);
  });

  test("rejects a dirty tree", () => {
    const work = setupRepo();
    sh(work, ["checkout", "-b", "feature/x"]);
    sh(work, ["push", "-u", "origin", "feature/x"]);
    writeFileSync(join(work, "dirty.txt"), "wip\n");
    expect(() => runRemotePreflight(work)).toThrow(/Uncommitted/);
  });

  test("rejects a branch without upstream", () => {
    const work = setupRepo();
    sh(work, ["checkout", "-b", "feature/no-upstream"]);
    expect(() => runRemotePreflight(work)).toThrow(/no upstream/);
  });

  test("rejects unpushed commits", () => {
    const work = setupRepo();
    sh(work, ["checkout", "-b", "feature/ahead"]);
    sh(work, ["push", "-u", "origin", "feature/ahead"]);
    writeFileSync(join(work, "b.txt"), "local\n");
    sh(work, ["add", "-A"]);
    sh(work, ["commit", "-m", "local only"]);
    expect(() => runRemotePreflight(work)).toThrow(/unpushed/);
  });

  test("accepts a clean pushed feature branch", () => {
    const work = setupRepo();
    sh(work, ["checkout", "-b", "feature/ready"]);
    sh(work, ["push", "-u", "origin", "feature/ready"]);
    const result = runRemotePreflight(work);
    expect(result.branch).toBe("feature/ready");
    expect(result.repoUrl.length).toBeGreaterThan(0);
  });

  test("detects trunk from origin HEAD", () => {
    const work = setupRepo();
    expect(detectTrunkBranch(work)).toBe("main");
  });
});

describe("stripCredentials", () => {
  test("removes embedded PATs from https URLs", () => {
    expect(stripCredentials("https://user:pat@github.com/org/repo.git")).toBe(
      "https://github.com/org/repo.git",
    );
  });

  test("leaves ssh-style URLs untouched", () => {
    expect(stripCredentials("git@github.com:org/repo.git")).toBe("git@github.com:org/repo.git");
  });
});
