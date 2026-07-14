/**
 * Read-only preflight for `orca agent tui --remote [branch]`
 * (spec/openspecs/remote-sessions.md).
 *
 * Branch lifecycle belongs to the sandbox: the worker's bootstrap decides
 * whether to clone the session branch or create it from the trunk. The local
 * CLI's job is only to NAME the branch and describe what will happen — it
 * never pushes, checks out, or otherwise mutates the local repo or origin.
 *
 * Branch naming:
 * - `--remote <branch>`: that branch (trunk rejected).
 * - `--remote` on a feature branch: the current branch.
 * - `--remote` on the trunk / detached HEAD: a generated `remote/<timestamp>`.
 *
 * Local-state observations (dirty tree, unpushed commits, branch not on
 * origin) are surfaced as warnings so the user knows what the session will
 * and won't contain — never as errors or auto-fixes.
 */

import { execFileSync } from "node:child_process";

export interface RemotePreflightResult {
  repoUrl: string;
  branch: string;
  /** Human-readable description of what the sandbox will do / what's excluded. */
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

function branchExistsOnOrigin(cwd: string, branch: string): boolean {
  return (gitTry(cwd, ["ls-remote", "--exit-code", "--heads", "origin", branch]) ?? "") !== "";
}

/** Warnings about local state the session won't include. Read-only. */
function localStateWarnings(cwd: string, branch: string, isCurrentBranch: boolean, onOrigin: boolean): string[] {
  const warnings: string[] = [];

  if (!onOrigin) {
    warnings.push(`origin/${branch} doesn't exist — the sandbox will create it from the trunk`);
    if (gitTry(cwd, ["rev-parse", "--verify", `refs/heads/${branch}`]) !== null) {
      warnings.push(`your local commits on ${branch} won't be included (push the branch first to include them)`);
    }
    return warnings;
  }

  if (!isCurrentBranch) return warnings;

  const dirty = (gitTry(cwd, ["status", "--porcelain"]) ?? "") !== "";
  if (dirty) warnings.push("uncommitted local changes won't be part of the session");

  const upstream = gitTry(cwd, ["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"]);
  if (upstream) {
    const localHead = gitTry(cwd, ["rev-parse", "HEAD"]);
    if (localHead && localHead !== gitTry(cwd, ["rev-parse", upstream])) {
      warnings.push("local unpushed commits won't be part of the session (git push to include them)");
    }
  }
  return warnings;
}

/**
 * Resolve the session branch name and describe what the sandbox will do.
 * Read-only: throws only when a session can't be described at all (not a
 * repo, no origin, trunk explicitly requested).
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
  const current = gitTry(cwd, ["branch", "--show-current"]);

  const requested = requestedBranch?.trim();
  if (requested === trunk) {
    throw new Error(
      `'${requested}' is the trunk. Remote sessions commit to their branch every turn — pick a feature branch name.`,
    );
  }

  let branch: string;
  let generated = false;
  const notes: string[] = [];
  if (requested) {
    branch = requested;
  } else if (current && current !== trunk) {
    branch = current;
  } else {
    branch = generateSessionBranchName();
    generated = true;
    notes.push(`session branch ${branch} will be created in the sandbox from the trunk`);
  }

  if (!generated) {
    const onOrigin = branchExistsOnOrigin(cwd, branch);
    notes.push(...localStateWarnings(cwd, branch, branch === current, onOrigin));
  }

  return {
    repoUrl: stripCredentials(repoUrl),
    branch,
    note: notes.length ? notes.join("; ") : undefined,
  };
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
