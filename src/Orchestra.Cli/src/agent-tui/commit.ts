import type { PipelineEvent } from "@orchestra/pipeline";
import type { TranscriptState } from "@orchestra/agent-client";
import {
  applyOrchestraPrefix,
  ensureGitRepoOrThrow,
  gitDiffSummary,
  hasGitChanges,
  inferCommitMessageWithAgent,
  runGitCommit,
  stageAllChanges,
} from "../lib/git-commit.js";

/** Regenerate OpenAPI / API contract artifacts when the repo defines a script. */
export async function regenerateApiContractIfConfigured(cwd?: string): Promise<{ success: boolean; message?: string }> {
  const { existsSync } = await import("node:fs");
  const { join } = await import("node:path");

  const repoDir = cwd ?? process.cwd();
  const contractScript = join(repoDir, "scripts", "generate-api-types.sh");
  if (!existsSync(contractScript)) return { success: true };

  const { spawnSync } = await import("node:child_process");
  const regen = spawnSync(contractScript, {
    cwd: repoDir,
    shell: true,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  if (regen.status !== 0) {
    const detail = (regen.stderr || regen.stdout || "").trim();
    return {
      success: false,
      message: detail
        ? `API contract regeneration failed: ${detail}`
        : `API contract regeneration failed (exit ${regen.status ?? "unknown"})`,
    };
  }

  return { success: true };
}

export async function runCommitPreflightValidation(opts: {
  cwd?: string;
  onEvent?: (event: PipelineEvent) => void;
}): Promise<{ success: boolean; message: string; skipped?: boolean }> {
  // Pipeline contract for TUI commit gating.
  // If a pipeline.yaml exists, run the validate workflow before staging/committing.
  // Keep this intentionally lightweight: if pipeline doesn't exist, skip.
  const { existsSync } = await import("node:fs");
  const { join } = await import("node:path");

  const repoDir = opts.cwd ?? process.cwd();
  const pipelinePath = join(repoDir, ".orchestra", "pipeline.yaml");
  const contract = await regenerateApiContractIfConfigured(repoDir);
  if (!contract.success) {
    return { success: false, message: contract.message ?? "API contract regeneration failed" };
  }

  if (!existsSync(pipelinePath)) {
    return {
      success: true,
      skipped: true,
      message: "No .orchestra/pipeline.yaml — skipping validation",
    };
  }

  // Import lazily to avoid overhead when no pipeline exists.
  const { runPipeline } = await import("@orchestra/pipeline");

  const result = await runPipeline({
    workflow: "validate",
    repoDir,
    context: "sandbox",
    onEvent: opts.onEvent,
  });

  if (result.success) {
    return { success: true, message: result.message ?? "Validation passed" };
  }

  return {
    success: false,
    message:
      result.message ??
      `Validation failed${result.failedStep ? ` at ${result.failedStep}` : ""} (exit ${result.exitCode})`,
  };
}

export function formatDiffStat(stat: string): string {
  return stat.replace(/\s+/g, " ").trim().slice(0, 160);
}

const FILE_EDIT_TOOLS = new Set(["write", "edit"]);

function firstLine(text: string): string {
  return text.trim().split("\n")[0]?.trim() ?? "";
}

function toolPathFromArgs(toolArgs?: string): string | null {
  if (!toolArgs) return null;
  try {
    const parsed = JSON.parse(toolArgs) as { path?: string };
    const path = parsed.path?.trim();
    return path || null;
  } catch {
    return null;
  }
}

function summarizeChangedFiles(files: string[]): string | null {
  const names = files.map((f) => f.trim()).filter(Boolean);
  if (names.length === 0) return null;
  const basenames = names.map((f) => f.split("/").pop() ?? f);
  if (basenames.length <= 3) return basenames.join(", ");
  return `${basenames.slice(0, 3).join(", ")} +${basenames.length - 3} more`;
}

function editedPathsFromTranscript(state: TranscriptState): string[] {
  const paths = new Set<string>();
  for (const msg of state.messages) {
    if (msg.role !== "tool" || !msg.toolName || !FILE_EDIT_TOOLS.has(msg.toolName)) continue;
    const path = toolPathFromArgs(msg.toolArgs);
    if (path) paths.add(path);
  }
  return [...paths];
}

/** Build a short commit subject from transcript + optional session goal. */
export function summarizeCommitSubject(opts: {
  transcript: TranscriptState;
  sessionGoal?: string;
  changedFiles?: string[];
}): string {
  const parts: string[] = [];

  const assistantReplies = opts.transcript.messages.filter((m) => m.role === "assistant").slice(-2);
  if (assistantReplies.length > 0) {
    const line = firstLine(assistantReplies[assistantReplies.length - 1]!.content);
    if (line) parts.push(line);
  }

  const userPrompts = opts.transcript.messages.filter((m) => m.role === "user").slice(-3);
  if (userPrompts.length > 0) {
    const line = firstLine(userPrompts[userPrompts.length - 1]!.content);
    if (line) parts.push(line);
  }

  if (parts.length === 0) {
    const goal = firstLine(opts.sessionGoal ?? "");
    if (goal) parts.push(goal);
  }

  const toolPaths = editedPathsFromTranscript(opts.transcript);
  const fileSummary = summarizeChangedFiles(opts.changedFiles?.length ? opts.changedFiles : toolPaths);
  if (fileSummary) parts.push(fileSummary);

  if (parts.length === 0) return "Update from orchestration";
  return parts.join(" · ").slice(0, 180);
}

export async function commitWithQuickMessage(opts: {
  transcript: TranscriptState;
  prefix?: string;
  cwd?: string;
  sessionGoal?: string;
  force?: boolean;
}): Promise<{ sha: string; message: string }> {
  const cwd = opts.cwd;
  const prefix = opts.prefix ?? "[orchestra]";

  ensureGitRepoOrThrow(cwd);
  if (!hasGitChanges(cwd)) throw new Error("No changes to commit");

  stageAllChanges(cwd);

  const { stat, files } = gitDiffSummary(cwd);
  const base = summarizeCommitSubject({
    transcript: opts.transcript,
    sessionGoal: opts.sessionGoal,
    changedFiles: files,
  });

  const message = stat ? `${prefix} ${base} (${stat})` : `${prefix} ${base}`;
  const finalMessage = message.trim() || `${prefix} Update`;
  const sha = runGitCommit(finalMessage, { cwd, force: opts.force });
  return { sha, message: finalMessage };
}

export async function commitWithAiMessage(opts: {
  prefix?: string;
  cwd?: string;
  model?: string;
  promptSeed?: string;
  force?: boolean;
}): Promise<{ sha: string; message: string }> {
  const cwd = opts.cwd;
  const prefix = opts.prefix ?? "[orchestra]";

  ensureGitRepoOrThrow(cwd);
  if (!hasGitChanges(cwd)) throw new Error("No changes to commit");

  stageAllChanges(cwd);

  const drafted = await inferCommitMessageWithAgent({
    cwd,
    model: opts.model,
    promptSeed: opts.promptSeed,
  });

  const finalMessage = applyOrchestraPrefix(prefix, drafted);
  const sha = runGitCommit(finalMessage, { cwd, force: opts.force });
  return { sha, message: finalMessage };
}

export async function commitFromTui(opts: {
  quick?: boolean;
  transcript: TranscriptState;
  prefix?: string;
  cwd?: string;
  sessionGoal?: string;
  model?: string;
  force?: boolean;
}): Promise<{ sha: string; message: string }> {
  if (opts.quick) {
    return commitWithQuickMessage({
      transcript: opts.transcript,
      prefix: opts.prefix,
      cwd: opts.cwd,
      sessionGoal: opts.sessionGoal,
      force: opts.force,
    });
  }

  return commitWithAiMessage({
    prefix: opts.prefix,
    cwd: opts.cwd,
    model: opts.model,
    force: opts.force,
  });
}
