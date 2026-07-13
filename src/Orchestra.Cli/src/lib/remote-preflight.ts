/**
 * Branch preparation for `orca agent tui --remote [branch]`
 * (spec/openspecs/remote-sessions.md).
 *
 * A remote session is branch-mediated: the sandbox clones the session branch
 * from origin, so preparation only needs the branch to exist there — it NEVER
 * touches the local working tree (no checkout, no pull). The local repo is
 * only read (current branch / HEAD) and, when a branch must be created or
 * updated on origin, pushed from.
 *
 * - `--remote <branch>` that exists on origin: use it as-is.
 * - `--remote <branch>` that exists only locally: push that ref to origin.
 * - `--remote <branch>` that doesn't exist: create it on origin from the
 *   current HEAD (`push origin HEAD:refs/heads/<branch>`).
 * - `--remote` on a feature branch: use the current branch, pushing it (and
 *   any unpushed commits) as needed.
 * - `--remote` on the trunk: create a `remote/<timestamp>` branch on origin
 *   from HEAD — the local checkout stays on the trunk.
 *
 * A dirty working tree is refused only when the session is being based on the
 * local HEAD (uncommitted changes would silently not be part of the session).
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
      "Uncommitted local changes — the session starts from your last pushed commit, so these " +
        "changes would be silently left out. Commit them (git add -A && git commit) or stash them, then rerun.",
    );
  }
}

function branchExistsOnOrigin(cwd: string, branch: string): boolean {
  return (gitTry(cwd, ["ls-remote", "--exit-code", "--heads", "origin", branch]) ?? "") !== "";
}

function branchExistsLocally(cwd: string, branch: string): boolean {
  return gitTry(cwd, ["rev-parse", "--verify", `refs/heads/${branch}`]) !== null;
}

/** Use an explicitly requested branch — created on origin if missing, never checked out locally. */
function prepareRequestedBranch(cwd: string, branch: string, trunk: string): RemotePreflightResult["note"] {
  if (branch === trunk) {
    throw new Error(
      `'${branch}' is the trunk. Remote sessions commit to their branch every turn — pick a feature branch name.`,
    );
  }

  if (branchExistsOnOrigin(cwd, branch)) {
    return `using existing origin/${branch} (pull it locally when you want the session's commits)`;
  }

  if (branchExistsLocally(cwd, branch)) {
    git(cwd, ["push", "-u", "origin", `${branch}:${branch}`]);
    return `pushed local branch ${branch} to origin`;
  }

  ensureCleanTree(cwd);
  git(cwd, ["push", "origin", `HEAD:refs/heads/${branch}`]);
  return `created origin/${branch} from your current HEAD`;
}

/** No branch given: session runs on the current feature branch, or a minted one when on the trunk. */
function prepareCurrentBranch(cwd: string, trunk: string): { branch: string; note?: string } {
  const current = gitTry(cwd, ["branch", "--show-current"]);

  if (!current || current === trunk) {
    ensureCleanTree(cwd);
    const branch = generateSessionBranchName();
    git(cwd, ["push", "origin", `HEAD:refs/heads/${branch}`]);
    return {
      branch,
      note: `created origin/${branch} from ${current ?? "HEAD"} — your local checkout is unchanged`,
    };
  }

  const upstream = gitTry(cwd, ["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"]);
  if (!upstream) {
    ensureCleanTree(cwd);
    git(cwd, ["push", "-u", "origin", `${current}:${current}`]);
    return { branch: current, note: `pushed ${current} to origin` };
  }

  const localHead = git(cwd, ["rev-parse", "HEAD"]);
  if (localHead !== gitTry(cwd, ["rev-parse", upstream])) {
    ensureCleanTree(cwd);
    git(cwd, ["push"]);
    return { branch: current, note: `pushed local commits on ${current}` };
  }

  return { branch: current };
}

/**
 * Prepare origin for a remote session and return repo URL + session branch.
 * Read-only with respect to the local working tree and current branch.
 * Throws with actionable guidance when preparation is impossible.
 */
export function runRemotePreflight(cwd: string = process.cwd(), requestedBranch?: string): RemotePreflightResult {
  if (gitTry(cwd, ["rev-parse", "--git-dir"]) === null) {
    throw new Error("Not a git repository — remote sessions need a repo with an origin remote.");
  }

  const repoUrl = gitTry(cwd, ["remote", "get-url", "origin"]);
  if (!repoUrl) {
    throw new Error("No origin remote configured — remote sessions clone from origin.");
  }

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
