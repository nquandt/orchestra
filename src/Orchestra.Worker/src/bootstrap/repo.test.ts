import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { prepareRepo } from "./repo.js";

function sh(cwd: string, args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
}

function setupOrigin(): string {
  const root = mkdtempSync(join(tmpdir(), "repo-boot-"));
  const origin = join(root, "origin.git");
  execFileSync("git", ["init", "--bare", "--initial-branch=main", origin]);

  const seed = join(root, "seed");
  execFileSync("git", ["clone", origin, seed]);
  sh(seed, ["config", "user.email", "t@example.com"]);
  sh(seed, ["config", "user.name", "T"]);
  sh(seed, ["config", "commit.gpgsign", "false"]);
  sh(seed, ["checkout", "-b", "main"]);
  writeFileSync(join(seed, "a.txt"), "base\n");
  sh(seed, ["add", "-A"]);
  sh(seed, ["commit", "-m", "base"]);
  sh(seed, ["push", "-u", "origin", "main"]);
  return origin;
}

const ENV_KEYS = [
  "REPO_URL",
  "REPO_BRANCH",
  "ORCHESTRA_WORK_BRANCH",
  "ORCHESTRA_BRANCH",
  "ORCHESTRA_REPO_DIR",
  "ORCHESTRA_REPO_STAGING",
  "ORCHESTRA_SCRATCH_DIR",
  "JOB_ID",
  "HOME",
  "GIT_CONFIG_NOSYSTEM",
] as const;
const savedEnv = new Map<string, string | undefined>(ENV_KEYS.map((k) => [k, process.env[k]]));
const GIT_CONFIG_KEYS = ["GIT_CONFIG_GLOBAL", "GIT_CONFIG_SYSTEM"] as const;
const savedGitConfig = new Map<string, string | undefined>(
  GIT_CONFIG_KEYS.map((k) => [k, process.env[k]]),
);

beforeEach(() => {
  const root = mkdtempSync(join(tmpdir(), "repo-boot-home-"));
  process.env.HOME = root;
  process.env.GIT_CONFIG_NOSYSTEM = "1";
  delete process.env.GIT_CONFIG_GLOBAL;
  delete process.env.GIT_CONFIG_SYSTEM;
});

afterEach(() => {
  for (const [k, v] of savedEnv) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  for (const [k, v] of savedGitConfig) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

function configureEnv(origin: string, workBranch: string): { repoDir: string } {
  const root = mkdtempSync(join(tmpdir(), "repo-boot-sbx-"));
  const repoDir = join(root, "repo");
  process.env.REPO_URL = origin;
  process.env.REPO_BRANCH = workBranch; // API passes job.Branch (the session branch) for remote jobs
  process.env.ORCHESTRA_WORK_BRANCH = workBranch;
  process.env.ORCHESTRA_REPO_DIR = repoDir;
  process.env.ORCHESTRA_REPO_STAGING = join(root, "staging");
  process.env.ORCHESTRA_SCRATCH_DIR = join(root, ".orchestra");
  process.env.JOB_ID = "testjob";
  return { repoDir };
}

describe("prepareRepo — remote session branch lifecycle", () => {
  test("clones an existing origin branch and works on it directly", async () => {
    const origin = setupOrigin();
    // Create the session branch on origin with a distinguishing commit.
    const helper = mkdtempSync(join(tmpdir(), "repo-boot-helper-"));
    execFileSync("git", ["clone", "--branch", "main", origin, join(helper, "c")]);
    const c = join(helper, "c");
    sh(c, ["config", "user.email", "t@example.com"]);
    sh(c, ["config", "user.name", "T"]);
    sh(c, ["config", "commit.gpgsign", "false"]);
    sh(c, ["checkout", "-b", "feature/existing"]);
    writeFileSync(join(c, "feature.txt"), "feature work\n");
    sh(c, ["add", "-A"]);
    sh(c, ["commit", "-m", "feature work"]);
    sh(c, ["push", "-u", "origin", "feature/existing"]);

    const { repoDir } = configureEnv(origin, "feature/existing");
    expect(await prepareRepo()).toBe(true);
    expect(existsSync(join(repoDir, "feature.txt"))).toBe(true);
    expect(sh(repoDir, ["branch", "--show-current"])).toBe("feature/existing");
    expect(process.env.ORCHESTRA_BRANCH).toBe("feature/existing");
  });

  test("creates a missing session branch from the trunk and pushes it to origin", async () => {
    const origin = setupOrigin();
    const { repoDir } = configureEnv(origin, "feature/brand-new");

    expect(await prepareRepo()).toBe(true);
    expect(sh(repoDir, ["branch", "--show-current"])).toBe("feature/brand-new");
    // Branch published to origin at bootstrap so the developer can pull it.
    const heads = execFileSync("git", ["ls-remote", "--heads", origin], { encoding: "utf8" });
    expect(heads).toContain("refs/heads/feature/brand-new");
    // Trunk detected for diff stats (REPO_BRANCH arrived as the session branch).
    expect(process.env.REPO_BRANCH).toBe("main");
  });
});
