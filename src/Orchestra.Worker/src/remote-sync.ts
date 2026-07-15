/**
 * Remote-session branch sync (spec/openspecs/remote-sessions.md): before each
 * turn, fetch the session branch and integrate commits the user pushed while
 * the agent was idle. Returns a prompt directive describing what changed (or a
 * conflict to resolve) so the agent starts the turn aware of the human's edits.
 */

import { existsSync } from "node:fs";
import type { WorkerContext } from "./context.js";
import type { FollowUpMessage, FollowUpSource } from "@orchestra/harness";
import { gitAt, gitTryAt } from "./git-handoff.js";

export interface RemoteSyncResult {
  outcome: "fast-forward" | "merged" | "conflict";
  commits: string;
}

/** Fetch + integrate remote commits on the session branch in one repo dir. Null when already in sync. */
function syncOneDir(ctx: WorkerContext, dir: string, branch: string): RemoteSyncResult | null {
  if (!existsSync(`${dir}/.git`)) return null;

  if (gitTryAt(dir, ["fetch", "origin", branch, "--prune"]) === null) {
    ctx.log(`Remote sync: fetch of origin/${branch} failed in ${dir} — continuing with local state`);
    return null;
  }

  const localHead = gitTryAt(dir, ["rev-parse", "HEAD"]);
  const remoteRef = gitTryAt(dir, ["rev-parse", "--verify", `origin/${branch}`]);
  if (!localHead || !remoteRef || localHead === remoteRef) return null;

  const newRemoteCommits = gitTryAt(dir, ["rev-list", "--count", `HEAD..origin/${branch}`]);
  if (!newRemoteCommits || newRemoteCommits === "0") return null;

  const commits = gitTryAt(dir, ["log", "--oneline", `HEAD..origin/${branch}`]) ?? "(unavailable)";

  // Local commits are pushed at every turn boundary, so this is normally a
  // fast-forward; a real merge only happens when both sides committed.
  let outcome: RemoteSyncResult["outcome"];
  try {
    gitAt(dir, ["merge", "--ff-only", `origin/${branch}`]);
    outcome = "fast-forward";
  } catch {
    try {
      gitAt(dir, ["merge", "--no-edit", `origin/${branch}`]);
      outcome = "merged";
    } catch {
      // Conflict: leave MERGE_HEAD in place — the agent resolves the files and
      // the turn-boundary commit completes the merge.
      outcome = "conflict";
    }
  }

  ctx.log(`Remote sync: ${outcome} — ${newRemoteCommits} remote commit(s) on ${branch} (${dir})`);
  return { outcome, commits };
}

/**
 * Fetch + integrate remote commits on the session branch. Null when already in
 * sync. Multi-repo (Phase W4): sync every repo, tagging each repo's commit lines
 * so the directive tells the agent which repo the human touched; a conflict in
 * any repo makes the whole result a conflict.
 */
export function syncRemoteBranch(ctx: WorkerContext): RemoteSyncResult | null {
  const branch = ctx.cfg.workBranch;
  const repos = ctx.cfg.repos ?? [];
  if (repos.length === 0) {
    return syncOneDir(ctx, ctx.cfg.repoDir, branch);
  }

  const parts: string[] = [];
  let anyConflict = false;
  let anyMerged = false;
  for (const repo of repos) {
    const result = syncOneDir(ctx, repo.dir, branch);
    if (!result) continue;
    if (result.outcome === "conflict") anyConflict = true;
    if (result.outcome === "merged") anyMerged = true;
    parts.push(`# ${repo.name}\n${result.commits}`);
  }
  if (parts.length === 0) return null;
  return {
    outcome: anyConflict ? "conflict" : anyMerged ? "merged" : "fast-forward",
    commits: parts.join("\n"),
  };
}

/** Prompt directive prepended to the next follow-up after a sync. */
export function buildRemoteSyncDirective(result: RemoteSyncResult, branch: string): string {
  if (result.outcome === "conflict") {
    return [
      `[[remote-sync]] Commits were pushed to ${branch} while you were idle, and merging them`,
      `produced conflicts that are now staged in the working tree:`,
      result.commits,
      `Resolve the conflict markers before doing anything else this turn, keeping both your`,
      `prior work and the intent of the remote changes.`,
    ].join("\n");
  }
  return [
    `[[remote-sync]] Commits were pushed to ${branch} while you were idle and have been`,
    `${result.outcome === "merged" ? "merged into" : "applied to"} your working tree:`,
    result.commits,
    `Review how they affect your plan before continuing.`,
  ].join("\n");
}

/**
 * FollowUpSource wrapper: syncs the session branch whenever a follow-up arrives,
 * prefixing the follow-up text with a sync directive when remote commits landed.
 */
export class RemoteSyncFollowUpSource implements FollowUpSource {
  constructor(
    private readonly inner: FollowUpSource,
    private readonly ctx: WorkerContext,
    private readonly sync: (ctx: WorkerContext) => RemoteSyncResult | null = syncRemoteBranch,
  ) {}

  enqueue(text: string): void {
    this.inner.enqueue(text);
  }

  cancel(): void {
    this.inner.cancel?.();
  }

  async waitForFollowUp(ms: number): Promise<string | FollowUpMessage | null> {
    const item = await this.inner.waitForFollowUp(ms);
    if (item === null) return null;
    let text = typeof item === "string" ? item : item.text;
    const origin = typeof item === "string" ? undefined : item.origin;

    // Prepend any out-of-band directives queued since the last turn (e.g. a
    // repo added mid-session, Phase W5), so the agent starts the turn aware.
    const pending = this.ctx.pendingDirectives?.splice(0) ?? [];
    if (pending.length > 0) text = `${pending.join("\n\n")}\n\n${text}`;

    let result: RemoteSyncResult | null = null;
    try {
      result = this.sync(this.ctx);
    } catch (err) {
      this.ctx.logError("Remote sync failed — continuing without sync", err);
    }
    if (!result) return { text, origin };

    await this.ctx.emit("session.remote-sync", {
      type: "session.remote-sync",
      jobId: this.ctx.cfg.jobId,
      branch: this.ctx.cfg.workBranch,
      outcome: result.outcome,
      commits: result.commits,
    });
    return { text: `${buildRemoteSyncDirective(result, this.ctx.cfg.workBranch)}\n\n${text}`, origin };
  }
}
