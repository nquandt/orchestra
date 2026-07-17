import { join } from "node:path";
import type { HarnessConfig } from "./types.js";
import { orcaCliCommand, orcaCliSelf } from "./orca-cli-self.js";
import { validationDirective } from "./validation-directive.js";

function pathsDirective(cfg: HarnessConfig): string {
  return `SANDBOX PATHS (critical — do not mix repo and scratch):
- ${cfg.cwd}: working repo directory. Edit ONLY when delivering code or content the user wants committed.
- ${cfg.scratchDir}: Orchestra scratch — never committed or pushed.
- ${cfg.scriptScratchDir}: ephemeral helper scripts (batch orca, one-off automation). Write and run scripts here, NOT under the repo.
- PR drafts: ${join(cfg.scratchDir, "pr.md")} when you made repo changes worth merging.
- Do NOT add orchestration or batch scripts to the repo (e.g. no scripts/create-*-tasks.sh in the clone).`;
}

function reposDirective(cfg: HarnessConfig): string {
  const repos = cfg.repos ?? [];
  if (repos.length < 2) return "";
  const lines = repos.map(
    (r) => `- ${r.dir} (${r.name}${r.description ? ` — ${r.description}` : ""}), branch ${r.branch}`,
  );
  return [
    `MULTI-REPO CHECKOUT — this job spans ${repos.length} repositories:`,
    ...lines,
    `- Each repo is a separate git checkout on the same work branch. Edit files in whichever repos the task requires.`,
    `- Orchestra commits and pushes each repo you change at the turn boundary and opens one pull request per changed repo — do NOT run git yourself.`,
    `- ${cfg.cwd} is the checkout root; use the per-repo paths above when editing.`,
  ].join("\n");
}

function prDraftDirective(cfg: HarnessConfig): string {
  const prPath = join(cfg.scratchDir, "pr.md");
  return `PULL REQUEST DESCRIPTION (required when you edit repo files under ${cfg.cwd}):
- Before your final turn, write ${prPath} with accurate, specific content:
  # <concise title matching the work>
  ## Summary
  <what changed and why — reference concrete files/behaviors>
  ## Test plan
  - [ ] <how to verify>
- Describe what you actually changed; Orchestra also attaches git diff stats when opening the PR.
- Never commit ${prPath} — it lives in scratch only.`;
}

function autonomousDirective(cfg: HarnessConfig): string {
  return `ORCHESTRA AUTONOMOUS MODE — follow strictly:
- Do NOT ask the user clarifying questions in prose. Make reasonable decisions and proceed.
- When choosing file locations or similar ambiguities, pick the best option and implement it.
- Repo edits (${cfg.cwd}): only for code/content deliverables the user wants in git. Orchestration scripts belong in ${cfg.scriptScratchDir}.
- For file creation, refactors, or multi-file edits: use write or edit with complete file contents. Do NOT build files by awk/sed/grep heredocs — that breaks syntax.
- Do NOT stop after exploration (ls, find, read, --help). Deliver what the user asked for: scripts written and executed, orca tasks created, edits made.
- Do NOT end with an empty message while work remains. If the user asked for N tasks/scripts, produce them before stopping.
- Do NOT run git commit, git push, or git checkout — Orchestra auto-commits and pushes repo file changes when the turn completes.
- If you are TRULY blocked and cannot proceed without a human decision, end your last message with exactly:
  [[[ORCHESTRA:NEEDS_HUMAN]]]
  Optionally include a short reason on the line above. Do not use this token unless genuinely blocked.`;
}

function orcaCliDirective(cfg: HarnessConfig): string {
  const cli = orcaCliSelf();
  return `ORCHESTRA CLI (${cli}):
- The \`${cli}\` command is available with ORCA_TOKEN, ORCA_API_URL${cfg.jobId ? `, ORCA_JOB_ID=${cfg.jobId}` : ""}${cfg.taskId ? `, ORCA_TASK_ID=${cfg.taskId}` : ""} injected.
- Use \`${cli}\` for task management and platform dogfooding — do NOT install, build, or run src/Orchestra.Cli from the cloned repo.
- When the user asks to create tasks (fan-out, per-chapter, per-file, batch review, etc.), you MUST run \`${orcaCliCommand("task create")}\` for each item OR write and execute a script in ${cfg.scriptScratchDir} that calls it. Help/exploration alone does not satisfy the request.
- For chapter/file batch work: write a script under ${cfg.scriptScratchDir}/, loop paths, call \`${orcaCliCommand('task create --title "Review ch-NN ..." --description "<prompt with chapter path>" --mode auto-continue --role engineer')}\` (adjust role/mode as appropriate), then run it with bash.
- Include repo context in task descriptions: repo URL from \`${orcaCliCommand("whoami")}\`, primary branch as the user specified (e.g. master/main).
- Examples: \`${orcaCliCommand("whoami")}\`, \`${orcaCliCommand('task create --title "..." --description "..."')}\`, \`${orcaCliCommand("task list --status completed")}\`, \`${orcaCliCommand("task update <id> --status ready")}\`, \`${orcaCliCommand('task note --summary "..."')}\`, \`${orcaCliCommand('task complete --summary "..."')}\`.
- Run \`${orcaCliCommand("task --help")}\` for flags; prefer executing creates over reading help repeatedly.`;
}

function taskNotesDirective(taskId: string | undefined): string {
  if (!taskId) return "";
  return `TASK NOTES (required before your final turn ends — task ${taskId}):
- Leave concrete findings: what you checked, pass/fail, file paths, gaps, whether a PR is needed.
- wait-for-human (default): \`orca task note --summary "findings..."\` — does NOT complete the task; a human reviews on the task board.
- auto-continue only: \`orca task complete --summary "what you did"\` — closes the task and unlocks dependents.
- Validation/audit work with NO code changes MUST still call \`orca task note\`.
- Optional: \`--artifact path-or-url\` for relevant files or links. Run \`orca task get ${taskId}\` to confirm mode.`;
}

/** Build the full prompt: directives joined with the user's prompt. */
export function buildPrompt(cfg: HarnessConfig, userPrompt: string): string {
  const parts = [pathsDirective(cfg)];
  const validation = validationDirective("worker", cfg.cwd);
  if (validation) parts.push(validation);
  const repos = reposDirective(cfg);
  if (repos) parts.push(repos);
  parts.push(prDraftDirective(cfg));
  if (cfg.mode === "autonomous") parts.push(autonomousDirective(cfg));
  const taskNotes = taskNotesDirective(cfg.taskId);
  if (taskNotes) parts.push(taskNotes);
  if (cfg.orcaAvailable) parts.push(orcaCliDirective(cfg));
  parts.push(userPrompt);
  return parts.join("\n\n---\n\n");
}

/** Resolve idle-wait duration based on mode and whether the last turn needs a human. */
export function resolveIdleTimeoutMs(cfg: HarnessConfig, needsHuman: boolean): number {
  if (needsHuman) return cfg.waitingHumanTimeoutMs;
  if (cfg.mode === "autonomous") return cfg.autonomousIdleMs;
  return cfg.idleTimeoutMs;
}
