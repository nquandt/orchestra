/**
 * Mid-session repo add (web-portal-agent.md Phase W5): clone an additional
 * registry repo into a running session's sandbox, append it to the live
 * manifest, and queue a directive so the agent learns about it next turn.
 *
 * Registry-only by construction — the API only ever sends repos the user has
 * registered and credentialed; the worker never sees arbitrary URLs.
 */

import { basename } from "node:path";
import type { WorkerContext } from "./context.js";
import type { WorkerRepo } from "./config.js";
import { prepareRepoAt } from "./bootstrap/repo.js";

export interface AddRepoCommand {
  name?: string;
  url?: string;
  branch?: string;
  description?: string;
}

export async function addRepoToSession(ctx: WorkerContext, cmd: AddRepoCommand): Promise<void> {
  const url = cmd.url?.trim();
  const name = (cmd.name?.trim() || (url ? basename(url).replace(/\.git$/i, "") : "")) || "repo";
  const branch = cmd.branch?.trim() || ctx.cfg.workBranch;
  if (!url) {
    ctx.logError("add_repo command missing url — ignoring");
    return;
  }

  // Seed the original repo as the primary manifest entry when converting a
  // single-repo session to multi-repo (its checkout stays at ctx.cfg.repoDir).
  if ((ctx.cfg.repos ?? []).length === 0 && process.env.REPO_URL) {
    ctx.cfg.repos = [{
      name: basename(process.env.REPO_URL).replace(/\.git$/i, "") || "repo",
      dir: ctx.cfg.repoDir,
      url: process.env.REPO_URL,
      branch: ctx.cfg.workBranch,
    }];
  }

  if ((ctx.cfg.repos ?? []).some((r) => r.url === url || r.name === name)) {
    ctx.log(`add_repo: ${name} already present — ignoring`);
    return;
  }

  const dir = `/sandbox/repos/${name}`;
  ctx.log(`add_repo: cloning ${name} (${url}) into ${dir} on ${branch}…`);
  const ok = await prepareRepoAt({ url, dir, workBranch: branch, primary: false });
  if (!ok) {
    ctx.logError(`add_repo: failed to clone ${name}`);
    await ctx.emit("session.repo-add-failed", {
      type: "session.repo-add-failed", jobId: ctx.cfg.jobId, repo: name, url,
    });
    return;
  }

  const entry: WorkerRepo = { name, dir, url, branch, description: cmd.description };
  ctx.cfg.repos = [...(ctx.cfg.repos ?? []), entry];

  ctx.pendingDirectives.push(
    `[[repo-added]] A new repository was added to this session: ${name} at ${dir}` +
      `${cmd.description ? ` — ${cmd.description}` : ""} (branch ${branch}). ` +
      `Use it as needed; Orchestra commits and opens a PR for it if you make changes.`,
  );

  await ctx.emit("session.repo-added", {
    type: "session.repo-added", jobId: ctx.cfg.jobId, repo: name, url, dir, branch,
  });
  ctx.log(`add_repo: ${name} ready at ${dir}`);
}
