/**
 * System-directive construction prepended to the user's prompt: sandbox paths,
 * autonomous-mode rules, orca CLI usage, and task-note requirements.
 */

import { join } from "node:path";
import type { Config } from "./config.js";

function sandboxPathsDirective(cfg: Config): string {
  return `SANDBOX PATHS (critical — do not mix repo and scratch):
- ${cfg.repoDir}: cloned git repo (pi cwd). Edit ONLY when delivering code or content the user wants committed to the repo.
- ${cfg.scratchDir}: Orchestra scratch — never committed or pushed.
- ${cfg.scriptScratchDir}: ephemeral helper scripts (batch orca, one-off automation). Write and run scripts here, NOT under the repo.
- PR drafts: ${join(cfg.scratchDir, "pr.md")} when you made repo changes worth merging.
- Do NOT add orchestration or batch scripts to the repo (e.g. no scripts/create-*-tasks.sh in the clone).`;
}

function autonomousDirective(cfg: Config): string {
  return `ORCHESTRA AUTONOMOUS MODE — follow strictly:
- Do NOT ask the user clarifying questions in prose. Make reasonable decisions and proceed.
- When choosing file locations or similar ambiguities, pick the best option and implement it.
- Repo edits (${cfg.repoDir}): only for code/content deliverables the user wants in git. Orchestration scripts belong in ${cfg.scriptScratchDir}.
- Do NOT stop after exploration (ls, find, read, --help). Deliver what the user asked for: scripts written and executed, orca tasks created, edits made.
- Do NOT end with an empty message while work remains. If the user asked for N tasks/scripts, produce them before stopping.
- Do NOT run git commit, git push, or git checkout — Orchestra auto-commits and pushes repo file changes when the turn completes.
- If you made repo code changes, optionally write a PR description to ${join(cfg.scratchDir, "pr.md")} (first line as # title, body below). Never commit that file.
- If you are TRULY blocked and cannot proceed without a human decision, end your last message with exactly:
  [[[ORCHESTRA:NEEDS_HUMAN]]]
  Optionally include a short reason on the line above. Do not use this token unless genuinely blocked.`;
}

function orcaCliDirective(cfg: Config): string {
  return `ORCHESTRA CLI (orca):
- The \`orca\` command is pre-installed at /usr/local/bin/orca with ORCA_TOKEN, ORCA_API_URL, ORCA_JOB_ID, and ORCA_PROJECT_ID injected.
- Use \`orca\` for task management and platform dogfooding — do NOT install, build, or run src/Orchestra.Cli from the cloned repo.
- When the user asks to create tasks (fan-out, per-chapter, per-file, batch review, etc.), you MUST run \`orca task create\` for each item OR write and execute a script in ${cfg.scriptScratchDir} that calls it. Help/exploration alone does not satisfy the request.
- For chapter/file batch work: write a script under ${cfg.scriptScratchDir}/, loop paths, call \`orca task create --title "Review ch-NN ..." --description "<prompt with chapter path>" --mode auto-continue --role engineer\` (adjust role/mode as appropriate), then run it with bash.
- Include repo context in task descriptions: repo URL from \`orca whoami\`, primary branch as the user specified (e.g. master/main).
- Examples: \`orca whoami\`, \`orca task create --title "..." --description "..."\`, \`orca task list --status completed\`, \`orca task update <id> --status ready\` (reopen a task), \`orca task note --summary "..."\`, \`orca task complete --summary "..."\`.
- Run \`orca task --help\` for flags; prefer executing creates over reading help repeatedly.`;
}

function taskNotesDirective(): string {
  const taskId = process.env.ORCA_TASK_ID;
  if (!taskId) return "";
  return `TASK NOTES (required before your final turn ends — task ${taskId}):
- Leave concrete findings: what you checked, pass/fail, file paths, gaps, whether a PR is needed.
- wait-for-human (default): \`orca task note --summary "findings..."\` — does NOT complete the task; a human reviews on the task board.
- auto-continue only: \`orca task complete --summary "what you did"\` — closes the task and unlocks dependents.
- Validation/audit work with NO code changes MUST still call \`orca task note\`.
- Optional: \`--artifact path-or-url\` for relevant files or links. Run \`orca task get ${taskId}\` to confirm mode.`;
}

/** Build the full prompt: directives joined with the user's prompt. */
export function buildPrompt(cfg: Config, userPrompt: string): string {
  const parts = [sandboxPathsDirective(cfg)];
  if (process.env.ORCHESTRA_AUTONOMOUS !== "false") parts.push(autonomousDirective(cfg));
  const taskNotes = taskNotesDirective();
  if (taskNotes) parts.push(taskNotes);
  if (process.env.ORCA_API_URL && process.env.ORCA_TOKEN) parts.push(orcaCliDirective(cfg));
  parts.push(userPrompt);
  return parts.join("\n\n---\n\n");
}
