import { describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  detectTrunkBranch,
  generateSessionBranchName,
  runRemotePreflight,
  stripCredentials,
} from "./remote-preflight.ts";

function sh(cwd: string, args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
}

function setupRepo(): { work: string; origin: string } {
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
  return { work, origin };
}

function originHasBranch(origin: string, branch: string): boolean {
  return execFileSync("git", ["ls-remote", "--heads", origin, branch], { encoding: "utf8" }).trim() !== "";
}

describe("runRemotePreflight — no branch argument", () => {
  test("on the trunk, creates and pushes a generated session branch", () => {
    const { work, origin } = setupRepo();
    const result = runRemotePreflight(work);
    expect(result.branch).toMatch(/^remote\/\d{8}-\d{6}$/);
    expect(sh(work, ["branch", "--show-current"])).toBe(result.branch);
    expect(originHasBranch(origin, result.branch)).toBe(true);
    expect(result.note).toContain("created session branch");
  });

  test("on a pushed feature branch, uses it as-is", () => {
    const { work } = setupRepo();
    sh(work, ["checkout", "-b", "feature/ready"]);
    sh(work, ["push", "-u", "origin", "feature/ready"]);
    const result = runRemotePreflight(work);
    expect(result.branch).toBe("feature/ready");
    expect(result.note).toBeUndefined();
  });

  test("on a feature branch without upstream, pushes it", () => {
    const { work, origin } = setupRepo();
    sh(work, ["checkout", "-b", "feature/local-only"]);
    const result = runRemotePreflight(work);
    expect(result.branch).toBe("feature/local-only");
    expect(originHasBranch(origin, "feature/local-only")).toBe(true);
  });

  test("with unpushed commits, pushes them", () => {
    const { work } = setupRepo();
    sh(work, ["checkout", "-b", "feature/ahead"]);
    sh(work, ["push", "-u", "origin", "feature/ahead"]);
    writeFileSync(join(work, "b.txt"), "local\n");
    sh(work, ["add", "-A"]);
    sh(work, ["commit", "-m", "local only"]);
    const result = runRemotePreflight(work);
    expect(result.note).toContain("pushed local commits");
    expect(sh(work, ["rev-parse", "HEAD"])).toBe(sh(work, ["rev-parse", "origin/feature/ahead"]));
  });
});

describe("runRemotePreflight — explicit branch argument", () => {
  test("creates a missing branch from HEAD and pushes it", () => {
    const { work, origin } = setupRepo();
    const result = runRemotePreflight(work, "feature/named");
    expect(result.branch).toBe("feature/named");
    expect(sh(work, ["branch", "--show-current"])).toBe("feature/named");
    expect(originHasBranch(origin, "feature/named")).toBe(true);
    expect(result.note).toContain("created feature/named");
  });

  test("checks out and pulls a branch that exists on origin", () => {
    const { work } = setupRepo();
    // Create the branch on origin from a second clone.
    sh(work, ["checkout", "-b", "feature/existing"]);
    writeFileSync(join(work, "remote.txt"), "already there\n");
    sh(work, ["add", "-A"]);
    sh(work, ["commit", "-m", "remote work"]);
    sh(work, ["push", "-u", "origin", "feature/existing"]);
    sh(work, ["checkout", "main"]);
    sh(work, ["branch", "-D", "feature/existing"]);

    const result = runRemotePreflight(work, "feature/existing");
    expect(result.branch).toBe("feature/existing");
    expect(sh(work, ["branch", "--show-current"])).toBe("feature/existing");
    expect(sh(work, ["log", "--oneline", "-1"])).toContain("remote work");
    expect(result.note).toContain("pulled origin");
  });

  test("pushes a branch that exists only locally", () => {
    const { work, origin } = setupRepo();
    sh(work, ["branch", "feature/local"]);
    const result = runRemotePreflight(work, "feature/local");
    expect(originHasBranch(origin, "feature/local")).toBe(true);
    expect(result.note).toContain("pushed existing local branch");
  });

  test("rejects the trunk as a session branch", () => {
    const { work } = setupRepo();
    expect(() => runRemotePreflight(work, "main")).toThrow(/trunk/);
  });
});

describe("runRemotePreflight — hard failures", () => {
  test("rejects a dirty tree", () => {
    const { work } = setupRepo();
    writeFileSync(join(work, "dirty.txt"), "wip\n");
    expect(() => runRemotePreflight(work)).toThrow(/Uncommitted/);
  });

  test("detects trunk from origin HEAD", () => {
    const { work } = setupRepo();
    expect(detectTrunkBranch(work)).toBe("main");
  });
});

describe("generateSessionBranchName", () => {
  test("uses a remote/<timestamp> format", () => {
    expect(generateSessionBranchName(new Date(2026, 6, 13, 14, 5, 9))).toBe("remote/20260713-140509");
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
