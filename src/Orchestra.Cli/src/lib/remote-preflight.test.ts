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

function originBranches(origin: string): string {
  return execFileSync("git", ["ls-remote", "--heads", origin], { encoding: "utf8" });
}

/** The whole preflight is read-only: origin refs and the local checkout never change. */
function snapshot(work: string, origin: string): string {
  return [originBranches(origin), sh(work, ["branch", "--show-current"]), sh(work, ["status", "--porcelain"])].join("|");
}

describe("runRemotePreflight — naming", () => {
  test("on the trunk, names a generated session branch without touching anything", () => {
    const { work, origin } = setupRepo();
    const before = snapshot(work, origin);
    const result = runRemotePreflight(work);
    expect(result.branch).toMatch(/^remote\/\d{8}-\d{6}$/);
    expect(result.note).toContain("created in the sandbox from the trunk");
    expect(snapshot(work, origin)).toBe(before);
  });

  test("on a pushed feature branch, names the current branch with no warnings", () => {
    const { work, origin } = setupRepo();
    sh(work, ["checkout", "-b", "feature/ready"]);
    sh(work, ["push", "-u", "origin", "feature/ready"]);
    const before = snapshot(work, origin);
    const result = runRemotePreflight(work);
    expect(result.branch).toBe("feature/ready");
    expect(result.note).toBeUndefined();
    expect(snapshot(work, origin)).toBe(before);
  });

  test("an explicit branch is passed through as-is", () => {
    const { work, origin } = setupRepo();
    sh(work, ["push", "origin", "main:feature/on-origin"]);
    const before = snapshot(work, origin);
    const result = runRemotePreflight(work, "feature/on-origin");
    expect(result.branch).toBe("feature/on-origin");
    expect(result.note).toBeUndefined();
    expect(snapshot(work, origin)).toBe(before);
  });

  test("rejects the trunk as an explicit session branch", () => {
    const { work } = setupRepo();
    expect(() => runRemotePreflight(work, "main")).toThrow(/trunk/);
  });
});

describe("runRemotePreflight — warnings (never errors, never fixes)", () => {
  test("explicit branch missing from origin: sandbox-will-create warning", () => {
    const { work, origin } = setupRepo();
    const before = snapshot(work, origin);
    const result = runRemotePreflight(work, "feature/not-yet");
    expect(result.note).toContain("doesn't exist — the sandbox will create it from the trunk");
    expect(snapshot(work, origin)).toBe(before);
  });

  test("local-only branch: warns local commits are excluded", () => {
    const { work, origin } = setupRepo();
    sh(work, ["branch", "feature/local-only"]);
    const result = runRemotePreflight(work, "feature/local-only");
    expect(result.note).toContain("local commits on feature/local-only won't be included");
    expect(originBranches(origin)).not.toContain("feature/local-only");
  });

  test("dirty tree on the session branch: warning, not an error", () => {
    const { work, origin } = setupRepo();
    sh(work, ["checkout", "-b", "feature/dirty"]);
    sh(work, ["push", "-u", "origin", "feature/dirty"]);
    writeFileSync(join(work, "wip.txt"), "wip\n");
    const result = runRemotePreflight(work);
    expect(result.branch).toBe("feature/dirty");
    expect(result.note).toContain("uncommitted local changes won't be part of the session");
    expect(sh(work, ["status", "--porcelain"])).toContain("wip.txt");
    expect(originBranches(origin)).toContain("feature/dirty");
  });

  test("unpushed commits: warning, not an auto-push", () => {
    const { work } = setupRepo();
    sh(work, ["checkout", "-b", "feature/ahead"]);
    sh(work, ["push", "-u", "origin", "feature/ahead"]);
    writeFileSync(join(work, "b.txt"), "local\n");
    sh(work, ["add", "-A"]);
    sh(work, ["commit", "-m", "local only"]);
    const result = runRemotePreflight(work);
    expect(result.note).toContain("unpushed commits won't be part of the session");
    // Not pushed: local is still ahead of origin.
    expect(sh(work, ["rev-parse", "HEAD"])).not.toBe(sh(work, ["rev-parse", "origin/feature/ahead"]));
  });
});

describe("helpers", () => {
  test("detects trunk from origin HEAD", () => {
    const { work } = setupRepo();
    expect(detectTrunkBranch(work)).toBe("main");
  });

  test("generateSessionBranchName uses a remote/<timestamp> format", () => {
    expect(generateSessionBranchName(new Date(2026, 6, 13, 14, 5, 9))).toBe("remote/20260713-140509");
  });

  test("stripCredentials removes embedded PATs and leaves ssh URLs alone", () => {
    expect(stripCredentials("https://user:pat@github.com/org/repo.git")).toBe("https://github.com/org/repo.git");
    expect(stripCredentials("git@github.com:org/repo.git")).toBe("git@github.com:org/repo.git");
  });
});
