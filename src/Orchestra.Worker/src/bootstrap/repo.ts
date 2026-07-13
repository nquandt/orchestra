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

  const trunk = process.env.REPO_BRANCH;
  if (!trunk || trunk === "__default__") {
    bootErr("REPO_BRANCH is unset or unresolved — API must resolve default branch before provisioning");
    return false;
  }
  const clean = stripGitCredentials(repoUrl);
  // Remote sessions work directly on the cloned feature branch; autonomous jobs
  // get a fresh orchestra/<jobId> branch off the trunk.
  const remoteWorkBranch = process.env.ORCHESTRA_WORK_BRANCH?.trim() || null;
  process.env.ORCHESTRA_BRANCH = remoteWorkBranch ?? `orchestra/${jobId}`;

  // Re-apply credentials immediately before clone (env may not have been visible at first boot).
  setupGitCredentials();
  const cloneUrl = authenticatedCloneUrl(clean);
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
      execFileSync(
        "git",
        ["clone", "--branch", trunk, "--single-branch", ...depthArgs, cloneUrl, staging],
        { stdio: ["ignore", "ignore", "pipe"] },
      );
      moveDir(staging, repoDir);
      cloned = true;
      break;
    } catch (err) {
      rmSync(staging, { recursive: true, force: true });
      const stderr = (err as { stderr?: { toString?: () => string } }).stderr?.toString?.() ?? "";
      if (attempt === maxAttempts) {
        bootErr(`git clone failed for ${clean} (branch ${trunk}) after ${maxAttempts} attempts`);
        if (stderr.trim()) {
          for (const line of stderr.trim().split("\n")) bootErr(`  ${line}`);
        }
        return false;
      }
      await sleep(attempt * 1000);
    }
  }
  if (!cloned) return false;

  rmSync(`${repoDir}/.pi`, { recursive: true, force: true });
  rmSync(`${scratchDir}/pr.md`, { force: true });
  rmSync(`${scratchDir}/handoff.json`, { force: true });

  if (!existsSync(`${repoDir}/.git`)) {
    bootErr(`no git repository at ${repoDir} after clone`);
    return false;
  }

  if (jobId) {
    if (!remoteWorkBranch) {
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
    const sha = execFileSync("git", ["rev-parse", "--short", "HEAD"], {
      cwd: repoDir,
      encoding: "utf8",
    }).trim();
    bootLog(`Repo ready on ${process.env.ORCHESTRA_BRANCH} @ ${sha}`);
  }

  return true;
}
