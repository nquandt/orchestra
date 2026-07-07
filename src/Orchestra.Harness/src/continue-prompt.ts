const CONTINUATION_LINE =
  /(if you want|next step|i can continue|remaining|still (missing|need)|not yet|todo|outstanding)/i;

const VAGUE_FOLLOW_UP =
  /^(?:(?:yes|yep|yeah|y|ok|okay|sure)(?:[\s,]+(?:continue|go on|keep going|let'?s continue|lets continue))?|continue|go on|keep going|let'?s continue|lets continue|please continue)[\s!.?]*$/i;

/** Short acknowledgements that carry no task signal — use /continue instead. */
export function isVagueFollowUp(text: string): boolean {
  return VAGUE_FOLLOW_UP.test(text.trim());
}

/** Pull a short hint from the prior assistant reply about what should happen next. */
export function extractContinuationHint(lastAssistantText: string): string | null {
  const trimmed = lastAssistantText.trim();
  if (!trimmed) return null;

  const lines = trimmed.split("\n");
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i]?.trim() ?? "";
    if (!line || !CONTINUATION_LINE.test(line)) continue;
    const start = Math.max(0, i - 1);
    const end = Math.min(lines.length, i + 4);
    return lines.slice(start, end).join("\n").trim();
  }

  const paragraphs = trimmed.split(/\n\n+/).map((p) => p.trim()).filter(Boolean);
  const last = paragraphs[paragraphs.length - 1];
  return last ? last.slice(0, 600) : null;
}

/**
 * Explicit continuation prompt for /continue — re-states session goal and prior
 * assistant context so the model stays on the active task.
 */
export function buildContinuePrompt(opts: {
  lastAssistantText: string;
  sessionGoal?: string;
}): string {
  const hint = extractContinuationHint(opts.lastAssistantText);
  const goal = opts.sessionGoal?.trim();

  const parts = [
    "Continue the active task from this session. Do NOT start unrelated exploration or answer a different question.",
    goal ? `Session goal:\n${goal}` : null,
    hint ? `Outstanding work from your previous reply:\n${hint}` : null,
    "Re-read the session memory sections (goal + what happened so far), then implement remaining changes with edit/write.",
  ].filter(Boolean);

  return parts.join("\n\n");
}
