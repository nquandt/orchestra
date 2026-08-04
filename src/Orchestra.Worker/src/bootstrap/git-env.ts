/**
 * Orchestra git auth for worker job sandboxes only.
 *
 * Agent PATs and git identity are configured only when the orchestrator has
 * provisioned a worker job (`ORCHESTRA_WORKER_JOB=1` + `JOB_ID`). Local dev,
 * unit tests, and non-worker processes never read ADO_PAT/GITHUB_PAT or write
 * credential files.
 *
 * Inside a job:
 * - Credential store: ORCHESTRA_SCRATCH_DIR/git/credentials
 * - Cloned repos: `--local` identity + credential helper
 * - Pre-clone network: PAT-in-URL and/or one-shot `git -c …` flags
 */

import { execFileSync } from "node:child_process";
import { appendFileSync, chmodSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const AGENT_EMAIL = "orchestra-agent@orchestra.dev";
const AGENT_NAME = "Orchestra Agent";

/**
 * True when running inside an orchestrator-provisioned worker job sandbox.
 * Set by AcaSandboxService / DockerSandboxService at provision time only.
 */
export function isWorkerJobRuntime(): boolean {
  return process.env.ORCHESTRA_WORKER_JOB === "1" && Boolean(process.env.JOB_ID?.trim());
}

/** Root for Orchestra-owned credential store files (worker jobs only). */
export function resolveOrchestraGitDir(): string {
  const explicit = process.env.ORCHESTRA_GIT_DIR?.trim();
  if (explicit) return explicit;
  const scratch = process.env.ORCHESTRA_SCRATCH_DIR?.trim() || "/sandbox/.orchestra";
  return join(scratch, "git");
}

export function orchestraGitCredentialsPath(): string {
  return join(resolveOrchestraGitDir(), "credentials");
}

/** Write the Orchestra PAT credential store file (worker job runtime only). */
export function writeOrchestraCredentialStore(): void {
  if (!isWorkerJobRuntime()) return;

  mkdirSync(resolveOrchestraGitDir(), { recursive: true });
  const credPath = orchestraGitCredentialsPath();
  writeFileSync(credPath, "");

  const adoPat = process.env.ADO_PAT;
  if (adoPat) {
    appendFileSync(credPath, `https://pat:${adoPat}@dev.azure.com\n`);
    appendFileSync(credPath, `https://pat:${adoPat}@*.visualstudio.com\n`);
  }
  const githubPat = process.env.GITHUB_PAT;
  if (githubPat) {
    appendFileSync(credPath, `https://x-access-token:${githubPat}@github.com\n`);
  }
  try {
    chmodSync(credPath, 0o600);
  } catch {}
}

/**
 * One-shot git config args for pre-clone commands (worker job runtime only).
 * Returns [] outside a job — caller uses plain git against local test remotes.
 */
export function orchestraGitInlineConfigArgs(): string[] {
  if (!isWorkerJobRuntime()) return [];
  writeOrchestraCredentialStore();
  return ["-c", `credential.helper=store --file ${orchestraGitCredentialsPath()}`];
}

/** Configure agent identity + credential helper on a cloned repo (`--local`, job only). */
export function configureOrchestraRepoGit(repoDir: string): void {
  if (!isWorkerJobRuntime()) return;
  if (!existsSync(join(repoDir, ".git"))) return;

  writeOrchestraCredentialStore();
  const credPath = orchestraGitCredentialsPath();
  const setLocal = (key: string, value: string) => {
    execFileSync("git", ["config", "--local", key, value], { cwd: repoDir, stdio: "ignore" });
  };
  setLocal("credential.helper", `store --file ${credPath}`);
  setLocal("user.email", AGENT_EMAIL);
  setLocal("user.name", AGENT_NAME);

  // Signing off, explicitly, on the sandbox's own clone.
  //
  // A sandbox has no signing key and no TTY. If `commit.gpgsign` is true —
  // inherited from a system or global gitconfig baked into an image, or set by
  // the repository itself — git blocks on a passphrase prompt that nothing can
  // ever answer. There is no error and no output: the commit simply never
  // returns, the turn stalls, and the session dies at its idle timeout looking
  // like the model hung. Setting it `--local` keeps the scope to this clone and
  // cannot affect a developer's own machine.
  setLocal("commit.gpgsign", "false");
  setLocal("tag.gpgsign", "false");
}

/** PAT-in-URL for clone/ls-remote (worker job runtime only). */
export function authenticatedRemoteUrl(cleanUrl: string): string {
  if (!isWorkerJobRuntime()) return cleanUrl;

  const githubPat = process.env.GITHUB_PAT?.trim();
  const adoPat = process.env.ADO_PAT?.trim();
  try {
    const u = new URL(cleanUrl);
    if (githubPat && u.hostname === "github.com") {
      u.username = "x-access-token";
      u.password = githubPat;
      return u.toString();
    }
    if (adoPat && (u.hostname === "dev.azure.com" || u.hostname.endsWith(".visualstudio.com"))) {
      u.username = "pat";
      u.password = adoPat;
      return u.toString();
    }
  } catch {
    /* fall through */
  }
  return cleanUrl;
}

/** @deprecated Use writeOrchestraCredentialStore — kept for existing call sites. */
export function setupGitCredentials(): void {
  writeOrchestraCredentialStore();
}
