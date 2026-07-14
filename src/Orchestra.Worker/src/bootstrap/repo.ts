/**
 * Repository preparation (ported from entrypoint.sh `prepare_repo`): clone the
 * trunk branch to a staging dir with retry, move it into place, scrub leftover
 * state, and create the per-job work branch.
 */

import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, renameSync, rmSync } from "node:fs";
import { dirname } from "node:path";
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

/**
 * Prepare the repo. Returns true on success (or when there's no REPO_URL to
 * clone), false on a failure the caller should report as a startup error.
 */
export async function prepareRepo(): Promise<boolean> {
  const repoUrl = process.env.REPO_URL;
  if (!repoUrl) return true;

  const repoDir = process.env.ORCHESTRA_REPO_DIR || "/sandbox/repo";
  const staging = process.env.ORCHESTRA_REPO_STAGING || "/tmp/orchestra-repo-staging";
  const scratchDir = process.env.ORCHESTRA_SCRATCH_DIR || "/sandbox/.orchestra";
  const jobId = process.env.JOB_ID;

  // Remote sessions own their branch lifecycle here in the sandbox: the CLI
  // only names the branch; bootstrap decides clone-existing vs create-from-trunk
  // (spec/openspecs/remote-sessions.md).
  const remoteWorkBranch = process.env.ORCHESTRA_WORK_BRANCH?.trim() || null;
  process.env.ORCHESTRA_BRANCH = remoteWorkBranch ?? `orchestra/${jobId}`;

  const clean = stripGitCredentials(repoUrl);
  // Re-apply credentials immediately before clone (env may not have been visible at first boot).
  setupGitCredentials();
  const cloneUrl = authenticatedCloneUrl(clean);

  let trunk = process.env.REPO_BRANCH;
  let cloneBranch: string | null;
  let createWorkBranch = false;

  if (remoteWorkBranch) {
    // One ls-remote gets both the trunk (HEAD symref) and whether the session
    // branch already exists on origin.
    const info = lsRemoteInfo(cloneUrl, remoteWorkBranch);
    if (!info) {
      bootErr(`git ls-remote failed for ${clean} — cannot inspect remote branches`);
      return false;
    }
    if (info.trunk) {
      trunk = info.trunk;
      process.env.REPO_BRANCH = info.trunk;
    }
    if (info.branchExists) {
      cloneBranch = remoteWorkBranch;
      bootLog(`Remote session branch origin/${remoteWorkBranch} exists — cloning it`);
    } else {
      cloneBranch = null; // clone origin HEAD (the trunk)
      createWorkBranch = true;
      bootLog(`origin/${remoteWorkBranch} does not exist — will create it from the trunk`);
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
      // Remote sessions need history: the pre-turn sync merges commits the user
      // pushes mid-session, and shallow clones can't find merge bases.
      const depthArgs = remoteWorkBranch ? [] : ["--depth=1"];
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
  if (createWorkBranch) {
    const envTrunk = process.env.REPO_BRANCH;
    if (!envTrunk || envTrunk === "__default__" || envTrunk === remoteWorkBranch) {
      process.env.REPO_BRANCH = detectClonedBranch(repoDir) ?? "main";
    }
  }

  rmSync(`${repoDir}/.pi`, { recursive: true, force: true });
  rmSync(`${scratchDir}/pr.md`, { force: true });
  rmSync(`${scratchDir}/handoff.json`, { force: true });

  if (!existsSync(`${repoDir}/.git`)) {
    bootErr(`no git repository at ${repoDir} after clone`);
    return false;
  }

  if (jobId) {
    if (!remoteWorkBranch || createWorkBranch) {
      try {
        execFileSync("git", ["checkout", "-B", process.env.ORCHESTRA_BRANCH!], {
          cwd: repoDir,
          stdio: "ignore",
        });
      } catch {
        bootErr(`failed to create branch ${process.env.ORCHESTRA_BRANCH}`);
        return false;
      }
    }
    if (createWorkBranch) {
      // Publish the new session branch right away so the developer can pull it
      // between turns. Best-effort: the per-turn push will create it otherwise.
      try {
        execFileSync("git", ["push", "-u", "origin", remoteWorkBranch!], { cwd: repoDir, stdio: "ignore" });
        bootLog(`Created and pushed origin/${remoteWorkBranch}`);
      } catch {
        bootLog(`Could not push new branch ${remoteWorkBranch} yet — first turn-boundary push will create it`);
      }
    }
    const sha = execFileSync("git", ["rev-parse", "--short", "HEAD"], {
      cwd: repoDir,
      encoding: "utf8",
    }).trim();
    bootLog(`Repo ready on ${process.env.ORCHESTRA_BRANCH} @ ${sha}`);
  }

  return true;
}
