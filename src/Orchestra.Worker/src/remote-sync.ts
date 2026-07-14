/**
 * Remote-session branch sync (spec/openspecs/remote-sessions.md): before each
 * turn, fetch the session branch and integrate commits the user pushed while
 * the agent was idle. Returns a prompt directive describing what changed (or a
 * conflict to resolve) so the agent starts the turn aware of the human's edits.
 */

import { existsSync } from "node:fs";
import type { WorkerContext } from "./context.js";
import type { FollowUpMessage, FollowUpSource } from "@orchestra/harness";
import { git, gitTry } from "./git-handoff.js";

export interface RemoteSyncResult {
  outcome: "fast-forward" | "merged" | "conflict";
  commits: string;
}

/** Fetch + integrate remote commits on the session branch. Null when already in sync. */
export function syncRemoteBranch(ctx: WorkerContext): RemoteSyncResult | null {
  const branch = ctx.cfg.workBranch;
  if (!existsSync(`${ctx.cfg.repoDir}/.git`)) return null;

  if (gitTry(ctx, ["fetch", "origin", branch, "--prune"]) === null) {
    ctx.log(`Remote sync: fetch of origin/${branch} failed — continuing with local state`);
    return null;
  }

  const localHead = gitTry(ctx, ["rev-parse", "HEAD"]);
  const remoteRef = gitTry(ctx, ["rev-parse", "--verify", `origin/${branch}`]);
  if (!localHead || !remoteRef || localHead === remoteRef) return null;

  const newRemoteCommits = gitTry(ctx, ["rev-list", "--count", `HEAD..origin/${branch}`]);
  if (!newRemoteCommits || newRemoteCommits === "0") return null;

  const commits =
    gitTry(ctx, ["log", "--oneline", `HEAD..origin/${branch}`]) ?? "(unavailable)";

  // Local commits are pushed at every turn boundary, so this is normally a
  // fast-forward; a real merge only happens when both sides committed.
  let outcome: RemoteSyncResult["outcome"];
  try {
    git(ctx, ["merge", "--ff-only", `origin/${branch}`]);
    outcome = "fast-forward";
  } catch {
    try {
      git(ctx, ["merge", "--no-edit", `origin/${branch}`]);
      outcome = "merged";
    } catch {
      // Conflict: leave MERGE_HEAD in place — the agent resolves the files and
      // the turn-boundary commit completes the merge.
      outcome = "conflict";
    }
  }

  ctx.log(`Remote sync: ${outcome} — ${newRemoteCommits} remote commit(s) on ${branch}`);
  return { outcome, commits };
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
    const text = typeof item === "string" ? item : item.text;
    const origin = typeof item === "string" ? undefined : item.origin;

    let result: RemoteSyncResult | null = null;
    try {
      result = this.sync(this.ctx);
    } catch (err) {
      this.ctx.logError("Remote sync failed — continuing without sync", err);
    }
    if (!result) return item;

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
