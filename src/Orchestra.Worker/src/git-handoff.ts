/**
 * Git push + handoff: committing/pushing the work branch, building the commit
 * message and handoff object, PR-draft parsing, and the task-note fallback.
 */

import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { WorkerContext } from "./context.js";
import { redactSecrets, stripGitCredentials } from "./logging.js";
import { isOrchestrationOnlyPrompt } from "@orchestra/harness";
import { stripNeedsHumanToken } from "@orchestra/harness";
import { generateCommitMessage } from "./commit-strategy.js";
import type { HandoffObject, PrDraft } from "./types.js";

/** Run git in a specific dir, redacting secrets from any thrown error. */
export function gitAt(dir: string, args: string[]): string {
  try {
    return execFileSync("git", args, { cwd: dir, encoding: "utf8" }).trim();
  } catch (err) {
    const e = err as { stderr?: { toString?: () => string }; message?: string };
    const stderr = e.stderr?.toString?.() ?? "";
    const msg = redactSecrets([e.message, stderr].filter(Boolean).join("\n"));
    throw new Error(msg);
  }
}

export function gitTryAt(dir: string, args: string[]): string | null {
  try {
    return gitAt(dir, args);
  } catch {
    return null;
  }
}

/** Run git in the primary repo dir, redacting secrets from any thrown error. */
export function git(ctx: WorkerContext, args: string[]): string {
  return gitAt(ctx.cfg.repoDir, args);
}

export function gitTry(ctx: WorkerContext, args: string[]): string | null {
  return gitTryAt(ctx.cfg.repoDir, args);
}

function trunkBranch(ctx: WorkerContext): string {
  return ctx.cfg.trunkBranch;
}

function parsePorcelainPaths(porcelain: string): string[] {
  return porcelain
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const rest = line.slice(3).trim();
      const arrow = rest.indexOf(" -> ");
      return arrow >= 0 ? rest.slice(arrow + 4) : rest;
    });
}

function areEphemeralRepoChanges(paths: string[]): boolean {
  if (paths.length === 0) return false;
  return paths.every((p) => /^scripts\/[^/]+\.(sh|bash|py|js|mjs)$/i.test(p));
}

function discardEphemeralRepoChanges(ctx: WorkerContext): void {
  git(ctx, ["restore", "."]);
  gitTry(ctx, ["clean", "-fd", "--", "scripts/"]);
}

function readPrDraft(ctx: WorkerContext): PrDraft | null {
  const prPath = join(ctx.cfg.scratchDir, "pr.md");
  if (!existsSync(prPath)) return null;
  const raw = readFileSync(prPath, "utf8").trim();
  if (!raw) return null;
  const lines = raw.split("\n");
  let title: string | null = null;
  let bodyStart = 0;
  if (lines[0]?.startsWith("# ")) {
    title = lines[0].slice(2).trim();
    bodyStart = 1;
    while (bodyStart < lines.length && !lines[bodyStart].trim()) bodyStart++;
  }
  const body = lines.slice(bodyStart).join("\n").trim();
  return { title, body: body || raw, raw };
}

function firstMeaningfulLine(text: string): string | null {
  if (!text) return null;
  return (
    text
      .split("\n")
      .map((l) => l.trim())
      .find((l) => l.length > 0) ?? null
  );
}

function extractTaskTitleFromPrompt(prompt: string): string | null {
  for (const line of prompt.split("\n").map((l) => l.trim()).filter(Boolean)) {
    const taskMatch = /^Task\s+\S+:\s+(.+)$/i.exec(line);
    if (taskMatch) return taskMatch[1].trim();
    if (/^Role:/i.test(line)) continue;
    return line;
  }
  return null;
}

/** Turn `git diff --name-status` output into a markdown bullet list. */
export function formatChangedFiles(nameStatus: string | null): string | null {
  if (!nameStatus?.trim()) return null;
  const lines = nameStatus
    .trim()
    .split("\n")
    .map((line) => {
      const tab = line.indexOf("\t");
      if (tab < 0) return null;
      const status = line.slice(0, tab);
      const path = line.slice(tab + 1).trim();
      if (!path) return null;
      const label =
        status === "A"
          ? "Added"
          : status.startsWith("M")
            ? "Modified"
            : status.startsWith("D")
              ? "Deleted"
              : status.startsWith("R")
                ? "Renamed"
                : "Changed";
      return `- ${label} \`${path}\``;
    })
    .filter((line): line is string => line != null);
  return lines.length > 0 ? lines.join("\n") : null;
}

/** Copy the harness's best assistant reply into worker context for git handoff. */
export function syncAssistantSummary(ctx: WorkerContext): void {
  const text = ctx.harness?.assistantSummary?.trim();
  if (text) ctx.bestAssistantText = text;
}

function buildActivitySummary(
  ctx: WorkerContext,
  commitsAheadOfTrunk: number | null,
): string {
  const parts: string[] = [];
  if (commitsAheadOfTrunk && commitsAheadOfTrunk > 0) {
    parts.push(
      `${commitsAheadOfTrunk} commit${commitsAheadOfTrunk === 1 ? "" : "s"} pushed to ${ctx.cfg.workBranch}`,
    );
  }
  if (ctx.stats.filesWritten > 0) {
    parts.push(`${ctx.stats.filesWritten} file${ctx.stats.filesWritten === 1 ? "" : "s"} written`);
  }
  if (ctx.stats.orcaTaskCreates > 0) {
    parts.push(
      `${ctx.stats.orcaTaskCreates} task${ctx.stats.orcaTaskCreates === 1 ? "" : "s"} created`,
    );
  }
  return parts.join("; ");
}

export function composeHandoffSummaries(opts: {
  agentSummary: string;
  activitySummary: string;
  taskTitle: string | null;
  prDraft: PrDraft | null;
  diffStat: string | null;
  commitLog: string | null;
  changedFiles: string | null;
}): { summary: string; prDescription: string | null } {
  const agentSummary = opts.agentSummary.trim();
  const activitySummary = opts.activitySummary.trim();
  const narrative =
    agentSummary ||
    (opts.taskTitle ? `Completed: ${opts.taskTitle}` : "") ||
    "";

  const summary =
    narrative && activitySummary
      ? `${narrative}\n\n_${activitySummary}_`
      : narrative || activitySummary;

  if (opts.prDraft?.body) {
    return { summary, prDescription: opts.prDraft.body };
  }

  const changedFileList = formatChangedFiles(opts.changedFiles);
  const prParts: string[] = [];

  if (narrative) {
    prParts.push(`## Summary\n${narrative}`);
  } else if (opts.taskTitle) {
    prParts.push(`## Summary\n${opts.taskTitle}`);
  }

  if (changedFileList) prParts.push(`## What changed\n${changedFileList}`);
  if (opts.diffStat) prParts.push(`## Diff stat\n\`\`\`\n${opts.diffStat}\n\`\`\``);
  if (opts.commitLog) prParts.push(`## Commits\n\`\`\`\n${opts.commitLog}\n\`\`\``);

  if (prParts.length === 0 && activitySummary) {
    prParts.push(`## Summary\n${activitySummary}`);
  }

  if (prParts.length > 0 && !prParts.some((p) => p.startsWith("## Test plan"))) {
    prParts.push("## Test plan\n- [ ] Review changes and run relevant tests");
  }

  return {
    summary,
    prDescription: prParts.length > 0 ? prParts.join("\n\n") : null,
  };
}

/**
 * Build a commit message, preferring AI-generated from diff (new strategy),
 * falling back to prompt/summary based (legacy strategy).
 *
 * The new strategy invokes a temporary agent session to analyze the diff
 * and generate a clear, descriptive message. This keeps the main session
 * context clean and produces better commit messages.
 *
 * If generation fails or is disabled, falls back to the legacy approach
 * of using the job prompt and agent's last summary.
 */
async function buildCommitMessage(ctx: WorkerContext): Promise<string> {
  // Try the new AI-generated strategy first
  try {
    const generated = await generateCommitMessage(ctx);
    // Add a newline + diff stat if available (for context in the commit log)
    const trunkRef = gitTry(ctx, ["rev-parse", "--verify", `origin/${trunkBranch(ctx)}`]);
    if (trunkRef) {
      const diffStat = gitTry(ctx, ["diff", "--stat", `${trunkRef}..HEAD`]);
      if (diffStat) {
        return `${generated}\n\n${diffStat}`;
      }
    }
    return generated;
  } catch (err) {
    // Fall back to legacy strategy if generation fails
    ctx.log(`buildCommitMessage: generation failed, using fallback (${err instanceof Error ? err.message : String(err)})`);
    return buildLegacyCommitMessage(ctx);
  }
}

/**
 * Legacy commit message builder (used as fallback).
 * Constructs the message from job prompt and agent summary.
 */
function buildLegacyCommitMessage(ctx: WorkerContext): string {
  syncAssistantSummary(ctx);
  const prDraft = readPrDraft(ctx);
  const summary = stripNeedsHumanToken(ctx.bestAssistantText);
  const subject =
    prDraft?.title ||
    extractTaskTitleFromPrompt(ctx.cfg.prompt) ||
    firstMeaningfulLine(summary) ||
    "Agent session completed";
  const parts = [`[orchestra:${ctx.cfg.jobId}] ${subject.replace(/\s+/g, " ").slice(0, 120)}`];
  if (summary && summary !== subject) parts.push("", summary.slice(0, 3000));
  const trunkRef = gitTry(ctx, ["rev-parse", "--verify", `origin/${trunkBranch(ctx)}`]);
  if (trunkRef) {
    const diffStat = gitTry(ctx, ["diff", "--stat", `${trunkRef}..HEAD`]);
    if (diffStat) parts.push("", diffStat);
  }
  return parts.join("\n");
}

export function buildHandoffObject(ctx: WorkerContext): HandoffObject {
  syncAssistantSummary(ctx);
  if (existsSync(`${ctx.cfg.repoDir}/.git`)) refreshRemoteRefs(ctx);
  const prDraft = readPrDraft(ctx);
  const trunkRef = gitTry(ctx, ["rev-parse", "--verify", `origin/${trunkBranch(ctx)}`]);
  const commitsAheadOfTrunk = trunkRef
    ? parseInt(gitTry(ctx, ["rev-list", "--count", `${trunkRef}..HEAD`]) ?? "0", 10)
    : null;
  const diffStat = trunkRef ? gitTry(ctx, ["diff", "--stat", `${trunkRef}..HEAD`]) : null;
  const commitLog = trunkRef ? gitTry(ctx, ["log", "--oneline", `${trunkRef}..HEAD`]) : null;
  const changedFiles = trunkRef ? gitTry(ctx, ["diff", "--name-status", `${trunkRef}..HEAD`]) : null;
  const taskTitle = extractTaskTitleFromPrompt(ctx.cfg.prompt);

  const agentSummary = stripNeedsHumanToken(ctx.bestAssistantText);
  const activitySummary = buildActivitySummary(ctx, commitsAheadOfTrunk);
  const { summary, prDescription } = composeHandoffSummaries({
    agentSummary,
    activitySummary,
    taskTitle,
    prDraft,
    diffStat,
    commitLog,
    changedFiles,
  });

  return {
    jobId: ctx.cfg.jobId,
    workBranch: ctx.cfg.workBranch,
    // Only set when we actually pushed — HEAD alone is trunk tip on no-op runs.
    commitSha: ctx.lastPushedCommitSha,
    commitsAheadOfTrunk,
    // Any successful push is PR-eligible; commitsAheadOfTrunk can be 0 when
    // origin/main ref is missing/stale at handoff even though the branch pushed.
    hasMergeableChanges: ctx.lastPushedCommitSha != null,
    summary,
    prTitle: prDraft?.title ?? extractTaskTitleFromPrompt(ctx.cfg.prompt),
    prDescription,
    diffStat,
    commitLog,
    success: ctx.shutdownSuccess,
    exitReason: ctx.shutdownReason ?? "worker exit",
  };
}

export function writeHandoffFile(ctx: WorkerContext, handoff: HandoffObject): void {
  try {
    mkdirSync(ctx.cfg.scratchDir, { recursive: true });
    writeFileSync(join(ctx.cfg.scratchDir, "handoff.json"), JSON.stringify(handoff, null, 2));
  } catch (err) {
    ctx.logError("Failed to write handoff.json", err);
  }
}

export async function postTaskNoteIfNeeded(ctx: WorkerContext, handoff: HandoffObject): Promise<void> {
  const taskId = process.env.ORCA_TASK_ID;
  const apiUrl = process.env.ORCA_API_URL;
  const token = process.env.ORCA_TOKEN;
  const summary = handoff?.summary?.trim();
  if (!taskId || !apiUrl || !token || !summary) return;

  try {
    const res = await fetch(`${apiUrl.replace(/\/$/, "")}/api/tasks/${taskId}/note`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ summary, onlyIfEmpty: true }),
    });
    if (res.ok) {
      ctx.log(`Task notes synced to ${taskId} (handoff fallback)`);
    } else {
      const body = await res.text().catch(() => "");
      ctx.logError(`Task note fallback failed (${res.status}): ${body.slice(0, 200)}`);
    }
  } catch (err) {
    ctx.logError("Task note fallback request failed", err);
  }
}

function ensureCleanGitRemote(ctx: WorkerContext): void {
  if (!existsSync(`${ctx.cfg.repoDir}/.git`)) return;
  const base = process.env.REPO_URL
    ? stripGitCredentials(process.env.REPO_URL)
    : stripGitCredentials(git(ctx, ["remote", "get-url", "origin"]));
  git(ctx, ["remote", "set-url", "origin", base]);
}

function gitDiagnostics(ctx: WorkerContext): Record<string, string> {
  const currentBranch = gitTry(ctx, ["branch", "--show-current"]) ?? "(detached)";
  const head = gitTry(ctx, ["rev-parse", "--short", "HEAD"]) ?? "unknown";
  const trunk = trunkBranch(ctx);
  const trunkRef = gitTry(ctx, ["rev-parse", "--verify", `origin/${trunk}`]);
  const remoteWorkRef = gitTry(ctx, ["rev-parse", "--verify", `origin/${ctx.cfg.workBranch}`]);
  const aheadOfTrunk = trunkRef
    ? gitTry(ctx, ["rev-list", "--count", `${trunkRef}..HEAD`]) ?? "0"
    : "?";
  return { currentBranch, head, trunk, aheadOfTrunk, remoteWorkRef: remoteWorkRef?.slice(0, 7) ?? "none" };
}

function refreshRemoteRefs(ctx: WorkerContext): void {
  // Remote sessions keep a full clone (pre-turn merges need merge bases) —
  // depth-limited fetches would re-shallow it.
  if (ctx.cfg.remoteSession) {
    gitTry(ctx, ["fetch", "origin", ctx.cfg.workBranch, "--prune"]);
    return;
  }
  const trunk = trunkBranch(ctx);
  gitTry(ctx, ["fetch", "origin", trunk, "--depth=1", "--prune"]);
  gitTry(ctx, ["fetch", "origin", ctx.cfg.workBranch, "--depth=20", "--prune"]);
}

function hasUnpushedCommits(ctx: WorkerContext): boolean {
  const localHead = git(ctx, ["rev-parse", "HEAD"]);
  const remoteRef = gitTry(ctx, ["rev-parse", "--verify", `origin/${ctx.cfg.workBranch}`]);
  if (!remoteRef) {
    const trunkRef = gitTry(ctx, ["rev-parse", "--verify", `origin/${trunkBranch(ctx)}`]);
    if (!trunkRef) return true;
    const ahead = gitTry(ctx, ["rev-list", "--count", `${trunkRef}..HEAD`]);
    return ahead !== "0";
  }
  return localHead !== remoteRef;
}

/**
 * Multi-repo push (Phase W4): commit+push each manifest repo that changed, on
 * the shared work branch. Events carry a `repo` field so the API can open one
 * PR per changed repo. Reuses the dir-parameterized git helpers; each repo is
 * independent (one failing doesn't block the others).
 */
async function pushManifestRepos(ctx: WorkerContext, reason: string): Promise<void> {
  const { workBranch } = ctx.cfg;
  for (const repo of ctx.cfg.repos ?? []) {
    const dir = repo.dir;
    if (!existsSync(`${dir}/.git`)) {
      ctx.log(`Repo ${repo.name}: no git repository at ${dir} — push skipped`);
      continue;
    }
    try {
      // Clean remote (drop any PAT), then fetch the work branch for FF checks.
      const base = stripGitCredentials(repo.url);
      gitTryAt(dir, ["remote", "set-url", "origin", base]);
      gitTryAt(dir, ["fetch", "origin", workBranch, "--prune"]);

      const status = gitTryAt(dir, ["status", "--porcelain"]) ?? "";
      if (status) {
        const message = await buildCommitMessage(ctx);
        ctx.log(`Repo ${repo.name}: committing ${status.split("\n").length} changed file(s) (${reason})`);
        gitAt(dir, ["add", "-A"]);
        gitAt(dir, ["commit", "--no-gpg-sign", "-m", message]);
      }

      const head = gitAt(dir, ["rev-parse", "HEAD"]);
      const remoteRef = gitTryAt(dir, ["rev-parse", "--verify", `origin/${workBranch}`]);
      if (!status && remoteRef && head === remoteRef) {
        ctx.log(`Repo ${repo.name}: no changes to push (${reason})`);
        await ctx.emit("git.no-changes", {
          type: "git.no-changes", jobId: ctx.cfg.jobId, repo: repo.name, branch: workBranch, reason,
        });
        continue;
      }

      ctx.log(`Repo ${repo.name}: pushing ${workBranch} (${reason})...`);
      gitAt(dir, ["push", "-u", "origin", `HEAD:${workBranch}`]);
      ctx.log(`Repo ${repo.name}: pushed ${head.slice(0, 7)}`);
      await ctx.emit("git.branch-pushed", {
        type: "git.branch-pushed", jobId: ctx.cfg.jobId, repo: repo.name, branch: workBranch, commitSha: head, reason,
      });
    } catch (err) {
      const msg = redactSecrets((err as { message?: string })?.message ?? String(err));
      ctx.logError(`Repo ${repo.name}: git push failed (${reason})`, { message: msg });
      await ctx.emit("git.push-failed", {
        type: "git.push-failed", jobId: ctx.cfg.jobId, repo: repo.name, branch: workBranch, error: msg, reason,
      });
    }
  }
}

/** Commit + push the work branch if there are changes/unpushed commits. */
/**
 * Push only when the session is allowed to push on its own.
 *
 * Automatic pushing is **opt-in**: a session used to publish a branch to the real remote at the end
 * of every turn, with no way to turn it off, so anyone experimenting in a session pushed to a shared
 * repository from their first message. Explicit pushes (the Push branch control, which sends a
 * `push_branch` command) call `pushBranchIfChanged` directly and are unaffected.
 *
 * When auto-push is off, unpushed work is called out rather than silently dropped — the sandbox is
 * deleted when the session ends, and commits that were never pushed go with it.
 */
export async function autoPushIfEnabled(ctx: WorkerContext, reason = "session end"): Promise<void> {
  // Never push to trunk unprompted, whatever the setting says.
  //
  // A session works directly on the branch it was started with, and nothing stops that being
  // `main`. Combined with auto-push that is not "publish my feature branch", it is committing
  // straight to trunk on every turn — no branch, no review, no pull request. Enabling a convenience
  // setting must not silently opt someone into that, so the two are decided separately: an explicit
  // Push branch still works, because then a human has said so.
  if (ctx.cfg.autoPush && ctx.cfg.workBranch === ctx.cfg.trunkBranch) {
    ctx.log(
      `Auto-push is on, but this session works directly on ${ctx.cfg.trunkBranch} — refusing to push to trunk (${reason}). ` +
        `Use "Push branch" if that is genuinely what you want.`,
    );
    return;
  }

  if (ctx.cfg.autoPush) {
    await pushBranchIfChanged(ctx, reason);
    return;
  }

  if (!process.env.REPO_URL || !existsSync(`${ctx.cfg.repoDir}/.git`)) return;
  if (!hasUnpushedCommits(ctx)) return;

  const diag = gitDiagnostics(ctx);
  ctx.log(
    `Auto-push is off (${reason}) — branch ${diag.currentBranch} has unpushed commits (HEAD=${diag.head}). ` +
      `Use "Push branch" to publish them; they are lost when the sandbox is deleted.`,
  );
  await ctx.emit("git.push-skipped", {
    type: "git.push-skipped",
    jobId: ctx.cfg.jobId,
    branch: ctx.cfg.workBranch,
    reason,
    ...diag,
  });
}

export async function pushBranchIfChanged(ctx: WorkerContext, reason = "session end"): Promise<void> {
  const { workBranch } = ctx.cfg;
  // Multi-repo job: push each manifest repo (Phase W4).
  if ((ctx.cfg.repos ?? []).length > 0) {
    await pushManifestRepos(ctx, reason);
    return;
  }
  // Repo-less session: no git protocol at all — skip silently, not as a failure.
  if (!process.env.REPO_URL) return;
  if (!existsSync(`${ctx.cfg.repoDir}/.git`)) {
    const error = `No git repository in ${ctx.cfg.repoDir} — push skipped`;
    ctx.log(error);
    await ctx.emit("git.push-failed", {
      type: "git.push-failed",
      jobId: ctx.cfg.jobId,
      branch: workBranch,
      error,
      reason,
    });
    return;
  }

  // Use Orchestra's isolated credential store (configured at bootstrap).
  ensureCleanGitRemote(ctx);
  refreshRemoteRefs(ctx);

  try {
    let status = git(ctx, ["status", "--porcelain"]);

    if (status && isOrchestrationOnlyPrompt(ctx.cfg.prompt)) {
      const paths = parsePorcelainPaths(status);
      if (areEphemeralRepoChanges(paths)) {
        ctx.log(`Orchestration-only job — discarding ephemeral repo script changes: ${paths.join(", ")}`);
        discardEphemeralRepoChanges(ctx);
        status = gitTry(ctx, ["status", "--porcelain"]) ?? "";
      }
    }

    if (status) {
      const message = await buildCommitMessage(ctx);
      ctx.log(`Committing ${status.split("\n").length} changed file(s) before push (${reason})`);
      git(ctx, ["add", "-A"]);
      git(ctx, ["commit", "--no-gpg-sign", "-m", message]);
    }

    const head = git(ctx, ["rev-parse", "HEAD"]);
    if (!status && ctx.lastPushedCommitSha && head === ctx.lastPushedCommitSha) {
      ctx.log(`Already pushed ${head.slice(0, 7)} (${reason}) — skipping`);
      return;
    }

    if (!status && !hasUnpushedCommits(ctx)) {
      const diag = gitDiagnostics(ctx);
      ctx.log(
        `No changes to push (${reason}) — branch=${diag.currentBranch} HEAD=${diag.head} aheadOfTrunk=${diag.aheadOfTrunk} origin/${workBranch}=${diag.remoteWorkRef}`,
      );
      await ctx.emit("git.no-changes", {
        type: "git.no-changes",
        jobId: ctx.cfg.jobId,
        branch: workBranch,
        reason,
        ...diag,
      });
      return;
    }

    ctx.log(`Pushing branch ${workBranch} (${reason})...`);
    git(ctx, ["push", "-u", "origin", `HEAD:${workBranch}`]);

    const commitSha = head;
    ctx.lastPushedCommitSha = commitSha;
    ctx.log(`Pushed ${workBranch} (${commitSha})`);
    await ctx.emit("git.branch-pushed", {
      type: "git.branch-pushed",
      jobId: ctx.cfg.jobId,
      branch: workBranch,
      commitSha,
      reason,
    });
  } catch (err) {
    const msg = redactSecrets((err as { message?: string })?.message ?? String(err));
    const hint =
      msg.includes("403") || msg.includes("Write access") || msg.includes("Authentication failed")
        ? " — verify PAT has repo write access (GitHub: contents:write or classic repo scope; ADO: Code Read & Write)"
        : "";
    ctx.logError(`Git push failed (${reason})`, { message: msg });
    await ctx.emit("git.push-failed", {
      type: "git.push-failed",
      jobId: ctx.cfg.jobId,
      branch: workBranch,
      error: msg + hint,
      reason,
    });
  }
}
