/**
 * Git credential + identity setup (ported from entrypoint.sh). Writes
 * ~/.git-credentials with the injected PATs so later git network calls
 * authenticate without embedding the PAT in the remote URL.
 */

import { execFileSync } from "node:child_process";
import { appendFileSync, chmodSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

function gitConfig(args: string[]): void {
  execFileSync("git", ["config", ...args], { stdio: "ignore" });
}

export function setupGitCredentials(): void {
  gitConfig(["--global", "--replace-all", "credential.helper", "store"]);
  gitConfig(["--global", "user.email", "orchestra-agent@orchestra.dev"]);
  gitConfig(["--global", "user.name", "Orchestra Agent"]);

  const credPath = join(homedir(), ".git-credentials");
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
