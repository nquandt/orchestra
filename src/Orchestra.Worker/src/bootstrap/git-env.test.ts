import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, statSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import {
  authenticatedRemoteUrl,
  configureOrchestraRepoGit,
  isWorkerJobRuntime,
  orchestraGitCredentialsPath,
  resolveOrchestraGitDir,
  writeOrchestraCredentialStore,
} from "./git-env.js";

const SAVED_KEYS = [
  "ORCHESTRA_SCRATCH_DIR",
  "ORCHESTRA_GIT_DIR",
  "GITHUB_PAT",
  "ADO_PAT",
  "JOB_ID",
  "ORCHESTRA_WORKER_JOB",
] as const;
const saved = new Map<string, string | undefined>(SAVED_KEYS.map((k) => [k, process.env[k]]));

let scratchDir = "";

function enableWorkerJobRuntime(): void {
  process.env.JOB_ID = "testjob";
  process.env.ORCHESTRA_WORKER_JOB = "1";
}

beforeEach(() => {
  scratchDir = mkdtempSync(join(tmpdir(), "orca-git-env-"));
  process.env.ORCHESTRA_SCRATCH_DIR = scratchDir;
  delete process.env.ORCHESTRA_GIT_DIR;
  delete process.env.GITHUB_PAT;
  delete process.env.ADO_PAT;
  delete process.env.JOB_ID;
  delete process.env.ORCHESTRA_WORKER_JOB;
});

afterEach(() => {
  for (const [k, v] of saved) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

describe("git-env", () => {
  test("isWorkerJobRuntime is false outside orchestrator-provisioned jobs", () => {
    expect(isWorkerJobRuntime()).toBe(false);
    process.env.JOB_ID = "abc";
    expect(isWorkerJobRuntime()).toBe(false);
    process.env.ORCHESTRA_WORKER_JOB = "1";
    expect(isWorkerJobRuntime()).toBe(true);
  });

  test("writeOrchestraCredentialStore is a no-op outside worker job runtime", () => {
    process.env.GITHUB_PAT = "ghp_test";
    writeOrchestraCredentialStore();
    expect(existsSync(orchestraGitCredentialsPath())).toBe(false);
  });

  test("writeOrchestraCredentialStore does not touch user home in worker job runtime", () => {
    enableWorkerJobRuntime();
    const userCreds = join(homedir(), ".git-credentials");
    const userConfig = join(homedir(), ".gitconfig");
    const credMtimeBefore = existsSync(userCreds) ? statSync(userCreds).mtimeMs : null;
    const configMtimeBefore = existsSync(userConfig) ? statSync(userConfig).mtimeMs : null;

    writeOrchestraCredentialStore();

    expect(resolveOrchestraGitDir().startsWith(scratchDir)).toBe(true);
    expect(existsSync(orchestraGitCredentialsPath())).toBe(true);

    if (credMtimeBefore !== null) {
      expect(statSync(userCreds).mtimeMs).toBe(credMtimeBefore);
    }
    if (configMtimeBefore !== null) {
      expect(statSync(userConfig).mtimeMs).toBe(configMtimeBefore);
    }
  });

  test("configureOrchestraRepoGit sets repo-local config in worker job runtime", () => {
    enableWorkerJobRuntime();
    const root = mkdtempSync(join(tmpdir(), "orca-git-repo-"));
    const origin = join(root, "origin.git");
    execFileSync("git", ["init", "--bare", "--initial-branch=main", origin]);
    const repoDir = join(root, "repo");
    execFileSync("git", ["clone", origin, repoDir]);

    configureOrchestraRepoGit(repoDir);

    const localConfig = readFileSync(join(repoDir, ".git", "config"), "utf8");
    expect(localConfig).toContain("orchestra-agent@orchestra.dev");
    // Read the value back through git rather than matching raw file text: git escapes
    // backslashes when it writes the config, so a Windows path never matches literally.
    expect(
      execFileSync("git", ["config", "--local", "credential.helper"], { cwd: repoDir, encoding: "utf8" }).trim(),
    ).toBe(`store --file ${orchestraGitCredentialsPath()}`);

    expect(execFileSync("git", ["config", "--local", "user.name"], { cwd: repoDir, encoding: "utf8" }).trim()).toBe(
      "Orchestra Agent",
    );
  });

  test("authenticatedRemoteUrl ignores PATs outside worker job runtime", () => {
    process.env.GITHUB_PAT = "ghp_test";
    expect(authenticatedRemoteUrl("https://github.com/org/repo.git")).toBe("https://github.com/org/repo.git");
  });

  test("authenticatedRemoteUrl embeds GitHub PAT in worker job runtime", () => {
    enableWorkerJobRuntime();
    process.env.GITHUB_PAT = "ghp_test";
    expect(authenticatedRemoteUrl("https://github.com/org/repo.git")).toBe(
      "https://x-access-token:ghp_test@github.com/org/repo.git",
    );
  });

  test("honors ORCHESTRA_GIT_DIR override in worker job runtime", () => {
    enableWorkerJobRuntime();
    const custom = join(scratchDir, "custom-git");
    process.env.ORCHESTRA_GIT_DIR = custom;
    writeOrchestraCredentialStore();
    expect(orchestraGitCredentialsPath()).toBe(join(custom, "credentials"));
    expect(existsSync(join(custom, "credentials"))).toBe(true);
  });
});
