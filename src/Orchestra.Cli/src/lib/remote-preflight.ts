/**
 * Branch preparation for `orca agent tui --remote [branch]`
 * (spec/openspecs/remote-sessions.md).
 *
 * A remote session is branch-mediated: the sandbox only ever sees pushed
 * commits. Rather than refusing when the local repo isn't session-ready, this
 * prepares it:
 *
 * - `--remote <branch>`: use that branch — check it out and pull if it exists
 *   (origin or local), create it from the current HEAD and push it if not.
 * - `--remote` on a feature branch: use the current branch, pushing it (and
 *   any unpushed commits) as needed.
 * - `--remote` on the trunk: create a fresh `remote/<timestamp>` session
 *   branch from HEAD and push it.
 *
 * The only hard refusal is a dirty working tree — uncommitted changes can
 * never reach the sandbox and would collide with the agent's pushes later.
 */

import { execFileSync } from "node:child_process";

export interface RemotePreflightResult {
  repoUrl: string;
  branch: string;
  /** What preparation did, for display in the TUI status line. */
  note?: string;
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

/** Generated name for an ad-hoc session branch started from the trunk. */
export function generateSessionBranchName(now: Date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  return `remote/${stamp}`;
}

function ensureCleanTree(cwd: string): void {
  const status = gitTry(cwd, ["status", "--porcelain"]) ?? "";
  if (status) {
    throw new Error(
      "Uncommitted local changes — the sandbox only sees pushed commits. " +
        "Commit them (git add -A && git commit) or stash them, then rerun.",
    );
  }
}

function pushBranch(cwd: string, branch: string): void {
  git(cwd, ["push", "-u", "origin", `${branch}:${branch}`]);
}

function branchExistsOnOrigin(cwd: string, branch: string): boolean {
  return (gitTry(cwd, ["ls-remote", "--exit-code", "--heads", "origin", branch]) ?? "") !== "";
}

function branchExistsLocally(cwd: string, branch: string): boolean {
  return gitTry(cwd, ["rev-parse", "--verify", `refs/heads/${branch}`]) !== null;
}

/** Use an explicitly requested branch: checkout+pull if it exists, create+push if not. */
function prepareRequestedBranch(cwd: string, branch: string, trunk: string): RemotePreflightResult["note"] {
  if (branch === trunk) {
    throw new Error(
      `'${branch}' is the trunk. Remote sessions commit to their branch every turn — pick a feature branch name.`,
    );
  }

  if (branchExistsOnOrigin(cwd, branch)) {
    git(cwd, ["fetch", "origin", branch]);
    git(cwd, ["checkout", branch]);
    git(cwd, ["pull", "--ff-only", "origin", branch]);
    return `checked out ${branch} and pulled origin`;
  }

  if (branchExistsLocally(cwd, branch)) {
    git(cwd, ["checkout", branch]);
    pushBranch(cwd, branch);
    return `pushed existing local branch ${branch}`;
  }

  git(cwd, ["checkout", "-b", branch]);
  pushBranch(cwd, branch);
  return `created ${branch} from HEAD and pushed it`;
}

/** No branch given: reuse the current feature branch, or mint one when on the trunk. */
function prepareCurrentBranch(cwd: string, trunk: string): { branch: string; note?: string } {
  const current = gitTry(cwd, ["branch", "--show-current"]);

  if (!current || current === trunk) {
    const branch = generateSessionBranchName();
    git(cwd, ["checkout", "-b", branch]);
    pushBranch(cwd, branch);
    return { branch, note: `created session branch ${branch} from ${current ?? "HEAD"} and pushed it` };
  }

  const upstream = gitTry(cwd, ["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"]);
  if (!upstream) {
    pushBranch(cwd, current);
    return { branch: current, note: `pushed ${current} to origin` };
  }

  const localHead = git(cwd, ["rev-parse", "HEAD"]);
  if (localHead !== gitTry(cwd, ["rev-parse", upstream])) {
    git(cwd, ["push"]);
    return { branch: current, note: `pushed local commits on ${current}` };
  }

  return { branch: current };
}

/**
 * Prepare the repo for a remote session and return repo URL + session branch.
 * Throws with actionable guidance when preparation is impossible (not a repo,
 * dirty tree, no origin, requested branch is the trunk).
 */
export function runRemotePreflight(cwd: string = process.cwd(), requestedBranch?: string): RemotePreflightResult {
  if (gitTry(cwd, ["rev-parse", "--git-dir"]) === null) {
    throw new Error("Not a git repository — remote sessions need a repo with an origin remote.");
  }

  const repoUrl = gitTry(cwd, ["remote", "get-url", "origin"]);
  if (!repoUrl) {
    throw new Error("No origin remote configured — remote sessions clone from origin.");
  }

  ensureCleanTree(cwd);
  const trunk = detectTrunkBranch(cwd);

  const requested = requestedBranch?.trim();
  if (requested) {
    const note = prepareRequestedBranch(cwd, requested, trunk);
    return { repoUrl: stripCredentials(repoUrl), branch: requested, note };
  }

  const { branch, note } = prepareCurrentBranch(cwd, trunk);
  return { repoUrl: stripCredentials(repoUrl), branch, note };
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
