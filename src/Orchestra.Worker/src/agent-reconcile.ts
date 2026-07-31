/**
 * Reports this repo's declared agent identities to the API on job startup
 * (spec/openspecs/access-control.md — "Agent identities — declarative").
 *
 * Reconciliation runs on repo sync, and a job starting is when a worker has the repo checked out at
 * a known commit. The worker only REPORTS what the repo declares — it does not decide what is
 * honoured. Scope placement, project binding, and whether this repo is the tenant's central config
 * repo are all determined server-side, because a repo that could assert those could declare
 * authority beyond itself.
 */

import { loadAgentDefinitions } from "@orchestra/harness";
import { execFileSync } from "node:child_process";

/**
 * The commit actually checked out, which is what the declarations were read at.
 * Best-effort: provenance is worth recording but never worth failing a job over.
 */
export function resolveCommitSha(repoDir: string): string | undefined {
  try {
    const sha = execFileSync("git", ["rev-parse", "HEAD"], {
      cwd: repoDir,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    return sha || undefined;
  } catch {
    return undefined;
  }
}

export interface ReconcileDeps {
  log: (msg: string) => void;
  logError: (msg: string, err?: unknown) => void;
}

interface ReconcileResponse {
  created: string[];
  updated: string[];
  disabled: string[];
  warnings: string[];
}

/** Shape the API's ReconcileAgentsRequest expects. */
interface DeclarationPayload {
  id: string;
  name?: string;
  scope: string;
  role: string;
  capabilities: string[];
  teamId?: string;
  sourcePath: string;
  periodDays?: number;
  limitUsd?: number;
  maxJobsPerDay?: number;
  maxConcurrentJobs?: number;
  maxTokensPerMinute?: number;
}

/**
 * Collects the identity-declaring agent definitions from a checkout.
 * Exported for testing; returns an empty list when the repo declares none.
 */
export function collectDeclarations(repoDir: string): DeclarationPayload[] {
  // Repo scope only. A user-scope definition in ~/.orchestra lives on whatever machine happens to
  // be running the job and must never be able to declare tenant authority.
  const { definitions } = loadAgentDefinitions(repoDir, "\0no-user-scope");

  return definitions
    .filter((def) => def.identity !== undefined && def.scope === "repo")
    .map((def) => ({
      id: def.id,
      name: def.name,
      scope: def.identity!.scope,
      role: def.identity!.role,
      capabilities: def.identity!.capabilities,
      teamId: def.identity!.teamId,
      sourcePath: def.sourcePath,
      periodDays: def.identity!.limits?.periodDays,
      limitUsd: def.identity!.limits?.limitUsd,
      maxJobsPerDay: def.identity!.limits?.maxJobsPerDay,
      maxConcurrentJobs: def.identity!.limits?.maxConcurrentJobs,
      maxTokensPerMinute: def.identity!.limits?.maxTokensPerMinute,
    }));
}

/**
 * Reports declarations for one repo. Never throws: a reconciliation failure must not fail the job.
 * The consequence of skipping is that identities keep their previous capabilities, which is the
 * safe direction — capabilities do not silently widen because a sync did not happen.
 */
export async function reconcileAgentIdentities(
  repoDir: string,
  repoUrl: string,
  deps: ReconcileDeps,
): Promise<void> {
  const apiUrl = process.env.ORCA_API_URL;
  const token = process.env.ORCA_TOKEN;
  if (!apiUrl || !token || !repoUrl) return;

  const commitSha = resolveCommitSha(repoDir);

  let declarations: DeclarationPayload[];
  try {
    declarations = collectDeclarations(repoDir);
  } catch (err) {
    deps.logError("Could not read agent identity declarations", err);
    return;
  }

  // Still POST an empty list: that is how the API learns a declaration was REMOVED from the repo
  // and the identity must be disabled. Skipping the call would leave a deleted agent enabled.
  try {
    const response = await fetch(`${apiUrl}/api/agents/reconcile`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ repoUrl, commitSha, declarations }),
    });

    if (!response.ok) {
      deps.logError(`Agent identity reconciliation refused: ${response.status} ${await response.text()}`);
      return;
    }

    const result = (await response.json()) as ReconcileResponse;
    if (result.created.length || result.updated.length || result.disabled.length) {
      deps.log(
        `Agent identities reconciled — created: ${result.created.join(", ") || "none"}; ` +
          `updated: ${result.updated.join(", ") || "none"}; disabled: ${result.disabled.join(", ") || "none"}`,
      );
    }
    for (const warning of result.warnings) deps.log(`Agent identity warning: ${warning}`);
  } catch (err) {
    deps.logError("Agent identity reconciliation failed", err);
  }
}
