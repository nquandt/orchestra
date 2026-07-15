/**
 * Repository preparation (ported from entrypoint.sh `prepare_repo`): clone the
 * trunk branch to a staging dir with retry, move it into place, scrub leftover
 * state, and create the per-job work branch.
 *
 * Multi-repo jobs (spec/openspecs/web-portal-agent.md Phase W4) prepare each
 * manifest entry through prepareRepoAt(); the legacy env-driven single-repo
 * path is prepareRepo().
 */

import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, renameSync, rmSync } from "node:fs";
import { basename, dirname } from "node:path";
import { stripGitCredentials } from "../logging.js";
import { setupGitCredentials } from "./credentials.js";
import { bootErr, bootLog } from "./log.js";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Prefer PAT-in-URL for clone when available — credential.helper can miss on cold sandbox boot. */
function authenticatedCloneUrl(cleanUrl: string): string {
  const pat = process.env.GITHUB_PAT?.trim();
  if (!pat) return cleanUrl;
  try {
    const u = new URL(cleanUrl);
    if (u.hostname === "github.com") {
      u.username = "x-access-token";
      u.password = pat;
      return u.toString();
    }
  } catch {
    /* fall through */
  }
  return cleanUrl;
}

/** One ls-remote round trip: origin's HEAD branch (trunk) + whether `branch` exists. */
function lsRemoteInfo(cloneUrl: string, branch: string): { trunk: string | null; branchExists: boolean } | null {
  try {
    const out = execFileSync(
      "git",
      ["ls-remote", "--symref", cloneUrl, "HEAD", `refs/heads/${branch}`],
      { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
    );
    const trunkMatch = /^ref:\s+refs\/heads\/(\S+)\s+HEAD$/m.exec(out);
    const branchExists = new RegExp(`refs/heads/${branch.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`, "m").test(out);
    return { trunk: trunkMatch?.[1] ?? null, branchExists };
  } catch {
    return null;
  }
}

/** Branch the fresh clone is on (the trunk when cloned without --branch). */
function detectClonedBranch(repoDir: string): string | null {
  try {
    return execFileSync("git", ["branch", "--show-current"], { cwd: repoDir, encoding: "utf8" }).trim() || null;
  } catch {
    return null;
  }
}

/** Move a directory, falling back to copy+remove across filesystems. */
function moveDir(from: string, to: string): void {
  try {
    renameSync(from, to);
  } catch {
    cpSync(from, to, { recursive: true });
    rmSync(from, { recursive: true, force: true });
  }
}

export interface PrepareRepoOptions {
  url: string;
  dir: string;
  /** Session/work branch owned by the sandbox (clone it if it exists on origin, else create from trunk + push). Null = autonomous single-repo trunk clone. */
  workBranch: string | null;
  /** Primary repo: publishes REPO_BRANCH/ORCHESTRA_BRANCH env + scrubs scratch state. */
  primary: boolean;
}

/**
 * Prepare one repo. Returns true on success, false on a failure the caller
 * should report as a startup error.
 */
export async function prepareRepoAt(opts: PrepareRepoOptions): Promise<boolean> {
  const { url: repoUrl, dir: repoDir, workBranch, primary } = opts;
  const stagingRoot = process.env.ORCHESTRA_REPO_STAGING || "/tmp/orchestra-repo-staging";
  const staging = primary ? stagingRoot : `${stagingRoot}-${basename(repoDir)}`;
  const scratchDir = process.env.ORCHESTRA_SCRATCH_DIR || "/sandbox/.orchestra";
  const jobId = process.env.JOB_ID;

  const clean = stripGitCredentials(repoUrl);
  // Re-apply credentials immediately before clone (env may not have been visible at first boot).
  setupGitCredentials();
  const cloneUrl = authenticatedCloneUrl(clean);

  let trunk = primary ? process.env.REPO_BRANCH : undefined;
  let cloneBranch: string | null;
  let createWorkBranch = false;

  if (workBranch) {
    // One ls-remote gets both the trunk (HEAD symref) and whether the work
    // branch already exists on origin.
    const info = lsRemoteInfo(cloneUrl, workBranch);
    if (!info) {
      bootErr(`git ls-remote failed for ${clean} — cannot inspect remote branches`);
      return false;
    }
    if (info.trunk) {
      trunk = info.trunk;
      if (primary) process.env.REPO_BRANCH = info.trunk;
    }
    if (info.branchExists) {
      cloneBranch = workBranch;
      bootLog(`Branch origin/${workBranch} exists — cloning it (${clean})`);
    } else {
      cloneBranch = null; // clone origin HEAD (the trunk)
      createWorkBranch = true;
      bootLog(`origin/${workBranch} does not exist — will create it from the trunk (${clean})`);
    }
  } else {
    if (!trunk || trunk === "__default__") {
      bootErr("REPO_BRANCH is unset or unresolved — API must resolve default branch before provisioning");
      return false;
    }
    cloneBranch = trunk;
  }

  const maxAttempts = 3;
  let cloned = false;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    rmSync(staging, { recursive: true, force: true });
    rmSync(repoDir, { recursive: true, force: true });
    mkdirSync(dirname(repoDir), { recursive: true });

    try {
      // Work-branch clones need history: the pre-turn sync merges commits the
      // user pushes mid-session, and shallow clones can't find merge bases.
      const depthArgs = workBranch ? [] : ["--depth=1"];
      const branchArgs = cloneBranch ? ["--branch", cloneBranch, "--single-branch"] : [];
      execFileSync(
        "git",
        ["clone", ...branchArgs, ...depthArgs, cloneUrl, staging],
        { stdio: ["ignore", "ignore", "pipe"] },
      );
      moveDir(staging, repoDir);
      cloned = true;
      break;
    } catch (err) {
      rmSync(staging, { recursive: true, force: true });
      const stderr = (err as { stderr?: { toString?: () => string } }).stderr?.toString?.() ?? "";
      if (attempt === maxAttempts) {
        bootErr(`git clone failed for ${clean} (branch ${cloneBranch ?? "HEAD"}) after ${maxAttempts} attempts`);
        if (stderr.trim()) {
          for (const line of stderr.trim().split("\n")) bootErr(`  ${line}`);
        }
        return false;
      }
      await sleep(attempt * 1000);
    }
  }
  if (!cloned) return false;

  // REPO_BRANCH arrives as the session branch for remote jobs; when ls-remote's
  // symref didn't reveal the trunk and we cloned origin HEAD, the clone itself
  // tells us (used for commit-message diff stats).
  if (primary && createWorkBranch) {
    const envTrunk = process.env.REPO_BRANCH;
    if (!envTrunk || envTrunk === "__default__" || envTrunk === workBranch) {
      process.env.REPO_BRANCH = detectClonedBranch(repoDir) ?? "main";
    }
  }

  rmSync(`${repoDir}/.pi`, { recursive: true, force: true });
  if (primary) {
    rmSync(`${scratchDir}/pr.md`, { force: true });
    rmSync(`${scratchDir}/handoff.json`, { force: true });
  }

  if (!existsSync(`${repoDir}/.git`)) {
    bootErr(`no git repository at ${repoDir} after clone`);
    return false;
  }

  if (jobId) {
    const targetBranch = workBranch ?? process.env.ORCHESTRA_BRANCH ?? `orchestra/${jobId}`;
    if (!workBranch || createWorkBranch) {
      try {
        execFileSync("git", ["checkout", "-B", targetBranch], {
          cwd: repoDir,
          stdio: "ignore",
        });
      } catch {
        bootErr(`failed to create branch ${targetBranch}`);
        return false;
      }
    }
    if (createWorkBranch && workBranch) {
      // Publish the new work branch right away so the developer can pull it
      // between turns. Best-effort: the per-turn push will create it otherwise.
      try {
        execFileSync("git", ["push", "-u", "origin", workBranch], { cwd: repoDir, stdio: "ignore" });
        bootLog(`Created and pushed origin/${workBranch}`);
      } catch {
        bootLog(`Could not push new branch ${workBranch} yet — first turn-boundary push will create it`);
      }
    }
    const sha = execFileSync("git", ["rev-parse", "--short", "HEAD"], {
      cwd: repoDir,
      encoding: "utf8",
    }).trim();
    bootLog(`Repo ready at ${repoDir} on ${targetBranch} @ ${sha}`);
  }

  return true;
}

/**
 * Prepare the repo from legacy single-repo env (REPO_URL & friends). Returns
 * true on success (or when there's no REPO_URL to clone).
 */
export async function prepareRepo(): Promise<boolean> {
  const repoUrl = process.env.REPO_URL;
  if (!repoUrl) return true;

  const repoDir = process.env.ORCHESTRA_REPO_DIR || "/sandbox/repo";
  const jobId = process.env.JOB_ID;

  // Remote sessions own their branch lifecycle here in the sandbox: the CLI
  // only names the branch; bootstrap decides clone-existing vs create-from-trunk
  // (spec/openspecs/remote-sessions.md).
  const remoteWorkBranch = process.env.ORCHESTRA_WORK_BRANCH?.trim() || null;
  process.env.ORCHESTRA_BRANCH = remoteWorkBranch ?? `orchestra/${jobId}`;

  return prepareRepoAt({ url: repoUrl, dir: repoDir, workBranch: remoteWorkBranch, primary: true });
}
