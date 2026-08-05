import type { AgentMode } from "./types.js";

/**
 * Prompt directives per agent mode.
 *
 * These are guidance, not enforcement. Enforcement is the tool set the model is
 * offered (`buildToolsForMode`) — a mode whose restriction lived only here would be
 * a suggestion, and spec/openspecs/agent-modes.md is explicit that it must not be.
 * The directive exists so the model understands *why* its usual tools are missing
 * and produces something useful instead of retrying `write` until the turn ends.
 */
const PLAN_DIRECTIVE = `PLAN MODE:
- You are planning, not implementing. You have read, grep, glob, a read-only bash, and the \`plan\` tool.
- write, edit and git_commit are not available to you in this mode, and shell redirection is refused. Do not attempt them.
- Investigate the repository first, then call \`plan\` with the concrete steps you would take.
- Call \`plan\` again whenever the plan changes: each call REPLACES the previous plan in full, so always send the complete list of steps, not a delta.
- Finish by summarizing the plan in prose. The user reads the plan and switches the session to Agent mode to have it carried out.`;

const ASK_DIRECTIVE = `ASK MODE:
- You are answering questions about this repository, not changing it. You have read, grep, glob and a read-only bash.
- write, edit and git_commit are not available to you in this mode, and shell redirection is refused. Do not attempt them.
- Read what you need to answer accurately, cite concrete paths and line numbers, and answer in prose.
- If the user asks for a change to be made, explain what the change would be and tell them to switch the session to Agent mode.`;

export function modeDirective(mode: AgentMode): string | null {
  switch (mode) {
    case "plan":
      return PLAN_DIRECTIVE;
    case "ask":
      return ASK_DIRECTIVE;
    case "agent":
      return null;
  }
}

/** Append the mode directive to a resolved system prompt. `agent` changes nothing. */
export function applyModeDirective(systemPrompt: string, mode: AgentMode): string {
  const directive = modeDirective(mode);
  return directive ? `${systemPrompt}\n\n${directive}` : systemPrompt;
}
