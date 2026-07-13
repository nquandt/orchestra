/**
 * Preflight checks for `orca agent tui --remote` (spec/openspecs/remote-sessions.md).
 *
 * A remote session is branch-mediated: the sandbox only ever sees pushed
 * commits, so the local repo must be on a pushed, non-trunk branch with a
 * clean tree before the session starts.
 */

import { execFileSync } from "node:child_process";

export interface RemotePreflightResult {
  repoUrl: string;
  branch: string;
}

function git(cwd: string, args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
}

function gitTry(cwd: string, args: string[]): string | null {
  try {
    return git(cwd, args);
  } catch {
    return null;
  }
}

/** Trunk = origin's HEAD branch when known, else main/master heuristic. */
export function detectTrunkBranch(cwd: string): string {
  const originHead = gitTry(cwd, ["symbolic-ref", "--short", "refs/remotes/origin/HEAD"]);
  if (originHead) return originHead.replace(/^origin\//, "");
  for (const candidate of ["main", "master"]) {
    if (gitTry(cwd, ["rev-parse", "--verify", `refs/remotes/origin/${candidate}`])) return candidate;
  }
  return "main";
}

/**
 * Validate the working tree for a remote session. Throws with actionable
 * guidance on the first failed check; returns repo URL + branch on success.
 */
export function runRemotePreflight(cwd: string = process.cwd()): RemotePreflightResult {
  if (gitTry(cwd, ["rev-parse", "--git-dir"]) === null) {
    throw new Error("Not a git repository — remote sessions need a repo with a pushed branch.");
  }

  const branch = gitTry(cwd, ["branch", "--show-current"]);
  if (!branch) {
    throw new Error("Detached HEAD — check out a feature branch before starting a remote session.");
  }

  const trunk = detectTrunkBranch(cwd);
  if (branch === trunk) {
    throw new Error(
      `You are on the trunk (${trunk}). Remote sessions commit to the branch every turn — ` +
        `create a feature branch first: git checkout -b <feature-branch> && git push -u origin HEAD`,
    );
  }

  const status = gitTry(cwd, ["status", "--porcelain"]) ?? "";
  if (status) {
    throw new Error(
      "Uncommitted local changes — the sandbox only sees pushed commits. " +
        "Commit and push them first (or stash them): git add -A && git commit && git push",
    );
  }

  const upstream = gitTry(cwd, ["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"]);
  if (!upstream) {
    throw new Error(
      `Branch ${branch} has no upstream — push it first: git push -u origin ${branch}`,
    );
  }

  const localHead = git(cwd, ["rev-parse", "HEAD"]);
  const upstreamHead = gitTry(cwd, ["rev-parse", upstream]);
  if (localHead !== upstreamHead) {
    throw new Error(
      `Branch ${branch} has unpushed commits — the remote session clones from origin. ` +
        `Push first: git push`,
    );
  }

  const repoUrl = gitTry(cwd, ["remote", "get-url", "origin"]);
  if (!repoUrl) {
    throw new Error("No origin remote configured — remote sessions clone from origin.");
  }

  return { repoUrl: stripCredentials(repoUrl), branch };
}

/** Never send embedded PATs/credentials to the API. */
export function stripCredentials(url: string): string {
  try {
    const u = new URL(url);
    u.username = "";
    u.password = "";
    return u.toString();
  } catch {
    return url;
  }
}
