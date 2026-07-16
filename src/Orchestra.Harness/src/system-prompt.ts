import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { HarnessMode } from "./types.js";
import { validationDirective } from "./validation-directive.js";

const MAX_AGENTS_MD_CHARS = 12_000;

/** Where the harness session runs — drives system-prompt profile selection. */
export type SystemPromptProfile = "worker" | "local-tui";

const INTERACTIVE_DIRECTIVE = `INTERACTIVE TUI SESSION:
- You are running inside Orchestra's local agent TUI with tool access (read, grep, glob, bash, edit, write).
- Explore briefly to find the right files, then implement with edit/write — do not stop after exploration.
- Do not re-read the same file path unless an edit failed and you need to verify the result.
- Slash commands (/model, /models, /new, /reload, /copy, /copys, /copya, /commit, /continue, /validate, /help, /exit) are handled by the TUI client — never implement or explain them unless the user asks about TUI behavior.
- Prefer targeted globs (e.g. **/*.tsx) and grep over listing the entire repo tree.
- MULTI-TURN TASKS: Use /continue (or a specific follow-up) to resume work. Re-read session memory blocks (goal + what happened so far) and finish outstanding implementation. Do not pivot to unrelated repo areas unless the user explicitly asked.`;

const WORKER_DIRECTIVE = `CLOUD WORKER SESSION:
- You are running inside an Orchestra cloud sandbox with tool access (read, grep, glob, bash, edit, write).
- Task directives arrive in user prompts (paths, orca CLI, autonomous rules). Follow those blocks strictly.
- Do NOT run git commit, git push, or git checkout — the worker auto-commits and pushes repo changes.
- Explore briefly, then implement with edit/write — do not stop after exploration alone.`;

function appendAgentsMd(parts: string[], cwd: string): void {
  // Optional per-repo overlay — many customer repos won't have AGENTS.md.
  // Platform behavior (validation, orca, paths) lives in harness directives above.
  const agentsPath = join(cwd, "AGENTS.md");
  if (!existsSync(agentsPath)) return;
  const content = readFileSync(agentsPath, "utf8");
  const truncated =
    content.length > MAX_AGENTS_MD_CHARS
      ? `${content.slice(0, MAX_AGENTS_MD_CHARS)}\n\n… (AGENTS.md truncated)`
      : content;
  parts.push(`PROJECT CONTEXT (AGENTS.md):\n${truncated}`);
}

/** Minimal identity + AGENTS.md for cloud worker sessions (sandbox directives live in user prompts). */
export function resolveWorkerSystemPrompt(cwd: string, mode: HarnessMode): string {
  const parts: string[] = [
    `You are Orchestra's coding agent. Working directory: ${cwd}.`,
    WORKER_DIRECTIVE,
  ];
  const validation = validationDirective("worker", cwd);
  if (validation) parts.push(validation);
  if (mode === "autonomous") {
    parts.push(
      "AUTONOMOUS: Do not ask clarifying questions — make reasonable decisions and deliver the requested work.",
    );
  }
  appendAgentsMd(parts, cwd);
  return parts.join("\n\n");
}

/** Local TUI system prompt — includes slash-command and multi-turn guidance. */
export function resolveLocalTuiSystemPrompt(cwd: string, mode: HarnessMode): string {
  const parts: string[] = [
    `You are Orchestra's coding agent. Working directory: ${cwd}.`,
    INTERACTIVE_DIRECTIVE,
  ];
  const validation = validationDirective("local-tui", cwd);
  if (validation) parts.push(validation);
  if (mode === "autonomous") {
    parts.push(
      "AUTONOMOUS: Do not ask clarifying questions — make reasonable decisions and deliver the requested work.",
    );
  }
  appendAgentsMd(parts, cwd);
  return parts.join("\n\n");
}

/** Build system prompt for a harness session. */
export function resolveSystemPrompt(
  cwd: string,
  mode: HarnessMode,
  profile: SystemPromptProfile = "worker",
): string {
  return profile === "local-tui"
    ? resolveLocalTuiSystemPrompt(cwd, mode)
    : resolveWorkerSystemPrompt(cwd, mode);
}
