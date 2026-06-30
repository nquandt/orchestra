/**
 * Deliverable tracking + auto-continue heuristics. Counts files written and
 * orca task creations from tool activity, and decides whether the agent should
 * be nudged to continue when it stops before completing the request.
 */

import type { Config } from "./config.js";
import type { WorkerContext } from "./context.js";
import type { SessionStats } from "./types.js";

export function isScratchPath(cfg: Config, filePath: string | undefined): boolean {
  if (!filePath) return false;
  const norm = String(filePath).replace(/\\/g, "/");
  const scratchNorm = cfg.scratchDir.replace(/\\/g, "/");
  return norm.startsWith(scratchNorm) || norm.includes("/.orchestra/");
}

export function countOrcaTaskCreatesInOutput(resultText: string): number {
  if (!resultText || !/Creating task|"id"\s*:\s*"[a-f0-9]{12}"/i.test(resultText)) return 0;
  return (resultText.match(/"id"\s*:\s*"[a-f0-9]{12}"/g) || []).length;
}

/** Update session stats based on a completed tool execution. */
export function recordToolDeliverable(
  ctx: WorkerContext,
  toolName: string,
  args: Record<string, unknown>,
  resultText = "",
): void {
  const stats = ctx.stats;
  const name = (toolName || "").toLowerCase();
  if (name === "write" || name === "edit" || name === "patch") {
    const filePath = (args?.path ?? args?.file ?? "") as string;
    if (isScratchPath(ctx.cfg, filePath)) stats.scratchFilesWritten++;
    else stats.filesWritten++;
  }
  if (name !== "bash") return;
  const cmd = (args?.command ?? args?.cmd ?? "") as string;
  if (!/\borca\b/.test(cmd) && !countOrcaTaskCreatesInOutput(resultText)) return;
  stats.orcaRuns++;
  if (/\borca\s+task\s+create\b/.test(cmd)) stats.orcaTaskCreates++;
  else stats.orcaTaskCreates += countOrcaTaskCreatesInOutput(resultText);
}

export function isOrchestrationOnlyPrompt(userPrompt: string): boolean {
  return /\borca\s+task|create\s+(one\s+)?(orca\s+)?task|task\s+per|per\s+chapter|fan.?out|batch.*task/i.test(
    userPrompt,
  );
}

/** Decide whether to auto-continue: deliverables requested but not produced. */
export function shouldAutoContinuePrompt(ctx: WorkerContext, userPrompt: string): boolean {
  if (!ctx.cfg.autonomousMode || ctx.lastTurnNeedsHuman) return false;
  const stats: SessionStats = ctx.stats;
  const wantsOrcaTasks =
    /\borca\s+task|create.*(task|orca)|task per|per chapter|fan.?out|batch.*task/i.test(userPrompt);
  const wantsScript = /\bscript\b/i.test(userPrompt);
  const hasDeliverables =
    stats.filesWritten > 0 || stats.scratchFilesWritten > 0 || stats.orcaTaskCreates > 0;
  const scriptDelivered = stats.scratchFilesWritten > 0 || stats.filesWritten > 0;

  // Retry if orca tasks were requested but not created
  if (wantsOrcaTasks && stats.orcaTaskCreates === 0) return true;
  // Retry if scripts were requested but not delivered
  if (wantsScript && !scriptDelivered && stats.orcaTaskCreates === 0) return true;
  // Retry if agent went silent while requesting tasks/scripts
  if (!ctx.lastAssistantText?.trim() && stats.turnCount >= 3 && (wantsOrcaTasks || wantsScript))
    return true;

  // For general work (edits, expansions, refactoring), if the agent has explored
  // (multiple turns) but produced NO deliverables yet, retry once more. Catches
  // cases where the agent plans/reads but hasn't executed the actual work.
  const hasExplored = stats.turnCount >= 3;
  const noDeliverables = !hasDeliverables;
  const hasRelevantText = (ctx.lastAssistantText?.trim()?.length ?? 0) > 20;
  if (hasExplored && noDeliverables && hasRelevantText) return true;

  return false;
}

/**
 * Detect when the agent's last message announced more work it was about to do
 * ("Let me also check…", "Now I'll…", "Next, I'll…") — the signature of a model
 * (esp. smaller ones) that emitted preamble text then ended the turn WITHOUT
 * actually calling the tool it described. When this fires and the last turn made
 * no tool calls, a light "continue" nudge respects the agent's own plan instead
 * of slamming it with the heavy "do not stop at exploration" block.
 */
export function announcedMoreWork(text: string | null | undefined): boolean {
  const t = (text ?? "").trim();
  if (!t) return false;
  // Look at the tail — the announcement is typically the final sentence.
  const tail = t.slice(-200);
  return /\b(let me|let's|now i('|i\s+w)?ll|now i will|next,?\s+i('|i\s+w)?ll|i('|i\s+w)?ll (also|now|next)|i will (now|also)|going to (check|read|look|review|verify|examine))\b/i.test(
    tail,
  );
}

/** Build the auto-continue nudge prompt, tailored to the kind of work requested. */
export function buildAutoContinueMessage(cfg: Config, userPrompt: string): string {
  const isEditWork =
    /expand|rewrite|refactor|fix|update|edit|change|modify|add|improve|enhance/i.test(userPrompt);
  const isScriptWork = /script/i.test(userPrompt);
  const isTaskWork = /orca\s+task|create.*task|task per|per chapter|fan.?out|batch/i.test(userPrompt);

  const parts = [
    "Continue and complete the user's request in full.",
    "Do not stop at exploration or help output. You must deliver working changes.",
  ];

  if (isEditWork) {
    parts.push(
      "You explored the codebase/content but have NOT made the actual changes yet.",
      "Now execute the edits, writes, or modifications needed to complete the request.",
      `Use edit, write, or patch tools to make changes to repo files (${cfg.repoDir}).`,
      "Verify your changes are correct before ending.",
    );
  } else if (isScriptWork) {
    parts.push(
      `Write and execute the script(s) under ${cfg.scriptScratchDir}.`,
      "Do NOT add orchestration scripts to the repo itself.",
    );
  } else if (isTaskWork) {
    parts.push(
      `Run \`orca task create\` for each item (or write and execute a script in ${cfg.scriptScratchDir} that does).`,
    );
  }

  parts.push("", "Original request:", userPrompt.slice(0, 2500));

  return parts.join("\n");
}
