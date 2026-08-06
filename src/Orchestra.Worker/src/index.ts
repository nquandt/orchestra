/**
 * Worker process entry. Absorbs the bootstrap that entrypoint.sh used to do —
 * concurrency lock, sandbox layout, repo clone, large-prompt
 * spill, Foundry/pi config — then loads config and runs the worker.
 *
 * On any bootstrap failure it reports a startup error to Service Bus (the role
 * the old `report_failure` shell function played) and exits non-zero.
 */

import { lstatSync, mkdirSync, rmdirSync, rmSync, symlinkSync, unlinkSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { loadConfig, parseReposManifest } from "./config.js";
import { WorkerContext } from "./context.js";
import { reportStartupFailure } from "./emit-failure.js";
import { runWorker } from "./worker.js";
import { prepareRepo, prepareRepoAt } from "./bootstrap/repo.js";
import { bootstrapToolchain } from "./bootstrap/toolchain.js";
import { spillLargePrompt } from "./bootstrap/prompt-file.js";
import { bootErr, bootLog, initBootstrapLog } from "./bootstrap/log.js";
import { describeBootstrapFailure } from "./bootstrap/failure-report.js";

const LOCK_DIR = "/tmp/orchestra-entrypoint.lock.d";

/** Acquire the single-entrypoint lock. Returns false if another run holds it. */
function acquireLock(): boolean {
  try {
    mkdirSync(LOCK_DIR); // non-recursive: throws EEXIST if already held
  } catch {
    return false;
  }
  const release = () => {
    try {
      rmdirSync(LOCK_DIR);
    } catch {}
  };
  process.on("exit", release);
  return true;
}

/** Create sandbox dirs and point /workspace at the repo dir (or repos root when multi-repo). */
function setupSandboxLayout(): void {
  const multiRepo = parseReposManifest(process.env.ORCHESTRA_REPOS).length > 1;
  const repoDir = multiRepo
    ? process.env.ORCHESTRA_REPOS_ROOT || "/sandbox/repos"
    : process.env.ORCHESTRA_REPO_DIR || "/sandbox/repo";
  const scratchDir = process.env.ORCHESTRA_SCRATCH_DIR || "/sandbox/.orchestra";
  mkdirSync(dirname(repoDir), { recursive: true });
  mkdirSync(`${scratchDir}/scripts`, { recursive: true });

  // Drop a legacy /workspace dir so the symlink is unambiguous, then (re)link it.
  try {
    const st = lstatSync("/workspace");
    if (st.isSymbolicLink()) unlinkSync("/workspace");
    else rmSync("/workspace", { recursive: true, force: true });
  } catch {
    /* /workspace does not exist — fine */
  }
  try {
    symlinkSync(repoDir, "/workspace");
  } catch (err) {
    bootErr(`failed to symlink /workspace → ${repoDir}: ${(err as Error).message}`);
  }
}

async function bootstrap(): Promise<void> {
  process.env.ORCHESTRA_REPO_DIR ||= "/sandbox/repo";
  process.env.ORCHESTRA_SCRATCH_DIR ||= "/sandbox/.orchestra";
  process.env.ORCHESTRA_REPO_STAGING ||= "/tmp/orchestra-repo-staging";

  setupSandboxLayout();

  const manifest = parseReposManifest(process.env.ORCHESTRA_REPOS);
  if (manifest.length > 0) {
    // Multi-repo job (Phase W4): clone each manifest entry; same work branch
    // in every repo. First entry is the primary (publishes REPO_BRANCH env).
    for (const [i, entry] of manifest.entries()) {
      const ok = await prepareRepoAt({ url: entry.url, dir: entry.dir, workBranch: entry.branch || null, primary: i === 0 });
      if (!ok) throw new Error(`repository preparation failed for ${entry.name} — cannot run agent without git`);
    }
  } else if (process.env.REPO_URL) {
    const ok = await prepareRepo();
    if (!ok) throw new Error("repository preparation failed — cannot run agent without git");
  } else {
    // Repo-less session (web-portal-agent.md Phase W3): the workspace is an
    // empty ephemeral dir — no clone, no git protocol, no PR.
    mkdirSync(process.env.ORCHESTRA_REPO_DIR || "/sandbox/repo", { recursive: true });
  }

  spillLargePrompt();

  const repoDir = process.env.ORCHESTRA_REPO_DIR || "/sandbox/repo";
  const scratchDir = process.env.ORCHESTRA_SCRATCH_DIR || "/sandbox/.orchestra";
  if (existsSync(join(repoDir, ".git"))) {
    await bootstrapToolchain(repoDir, scratchDir);
  }
}

async function main(): Promise<void> {
  initBootstrapLog();
  bootLog("Starting...");

  if (!acquireLock()) {
    bootLog("Another entrypoint is already running — exiting");
    process.exit(0);
  }

  try {
    await bootstrap();
  } catch (err) {
    const msg = (err as { message?: string })?.message ?? String(err);
    bootErr(msg);
    process.env.ORCHESTRA_FAILURE_PHASE = "entrypoint";
    try {
      await reportStartupFailure(describeBootstrapFailure(msg), "entrypoint");
    } catch (reportErr) {
      bootErr(`failed to report startup failure: ${(reportErr as Error).message}`);
    }
    process.exit(1);
  }

  bootLog("Starting Node.js worker...");
  const cfg = loadConfig();
  const ctx = new WorkerContext(cfg);
  await runWorker(ctx);
}

void main();
