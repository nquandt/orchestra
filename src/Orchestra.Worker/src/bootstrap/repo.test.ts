import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { prepareRepo } from "./repo.js";
import { isolateWorkerEnv, type WorkerTestEnv } from "../test/worker-test-env.js";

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

let workerEnv: WorkerTestEnv;

beforeEach(() => {
  workerEnv = isolateWorkerEnv();
});

afterEach(() => {
  workerEnv.restore();
});

function configureEnv(origin: string, workBranch: string): { repoDir: string } {
  const root = mkdtempSync(join(tmpdir(), "repo-boot-sbx-"));
  const repoDir = join(root, "repo");
  process.env.REPO_URL = origin;
  process.env.REPO_BRANCH = workBranch; // API passes job.Branch (the session branch) for remote jobs
  process.env.ORCHESTRA_WORK_BRANCH = workBranch;
  process.env.ORCHESTRA_REPO_DIR = repoDir;
  process.env.ORCHESTRA_REPO_STAGING = join(root, "staging");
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

  test("creates a missing session branch locally, without publishing it", async () => {
    const origin = setupOrigin();
    const { repoDir } = configureEnv(origin, "feature/brand-new");

    expect(await prepareRepo()).toBe(true);
    expect(sh(repoDir, ["branch", "--show-current"])).toBe("feature/brand-new");
    // Deliberately NOT published at bootstrap. Opening a session used to write a branch to a shared
    // repository before any work existed, including for sessions abandoned straight away. The push
    // paths use `push -u origin HEAD:<branch>`, so origin gets it when there is something to send.
    const heads = execFileSync("git", ["ls-remote", "--heads", origin], { encoding: "utf8" });
    expect(heads).not.toContain("refs/heads/feature/brand-new");
    // Trunk detected for diff stats (REPO_BRANCH arrived as the session branch).
    expect(process.env.REPO_BRANCH).toBe("main");
  });
});

/**
 * Jobs (as opposed to sessions) get no ORCHESTRA_WORK_BRANCH: they clone REPO_BRANCH
 * directly, which the API resolved before provisioning.
 */
function configureJobEnv(origin: string, branch: string): { repoDir: string } {
  const root = mkdtempSync(join(tmpdir(), "repo-boot-job-"));
  const repoDir = join(root, "repo");
  process.env.REPO_URL = origin;
  process.env.REPO_BRANCH = branch;
  delete process.env.ORCHESTRA_WORK_BRANCH;
  process.env.ORCHESTRA_REPO_DIR = repoDir;
  process.env.ORCHESTRA_REPO_STAGING = join(root, "staging");
  process.env.JOB_ID = "testjob";
  return { repoDir };
}

describe("prepareRepo — job branch, when the recorded branch is wrong", () => {
  test("clones the recorded branch when the remote actually has it", async () => {
    const origin = setupOrigin();
    const { repoDir } = configureJobEnv(origin, "main");

    expect(await prepareRepo()).toBe(true);
    expect(existsSync(join(repoDir, "a.txt"))).toBe(true);
    expect(process.env.REPO_BRANCH).toBe("main");
  });

  test("falls back to the remote's default branch when the recorded one does not exist", async () => {
    // The exact production shape: the project row said "main" while the repo's trunk was
    // "master", so `git clone --branch main` failed and every job against that repo died
    // at bootstrap with "cannot run agent without git" — before the agent ran at all.
    const origin = mkdtempSync(join(tmpdir(), "repo-boot-master-"));
    const bare = join(origin, "origin.git");
    execFileSync("git", ["init", "--bare", "--initial-branch=master", bare]);
    const seed = join(origin, "seed");
    execFileSync("git", ["clone", bare, seed]);
    sh(seed, ["config", "user.email", "t@example.com"]);
    sh(seed, ["config", "user.name", "T"]);
    sh(seed, ["config", "commit.gpgsign", "false"]);
    writeFileSync(join(seed, "a.txt"), "base\n");
    sh(seed, ["add", "-A"]);
    sh(seed, ["commit", "-m", "base"]);
    sh(seed, ["push", "-u", "origin", "master"]);

    const { repoDir } = configureJobEnv(bare, "main");

    expect(await prepareRepo()).toBe(true);
    expect(existsSync(join(repoDir, "a.txt"))).toBe(true);
    // REPO_BRANCH is corrected to what the remote actually calls its trunk, since the
    // commit-message diff stats are taken against it.
    expect(process.env.REPO_BRANCH).toBe("master");
  });
});
