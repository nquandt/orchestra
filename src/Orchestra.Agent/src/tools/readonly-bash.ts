import type { ToolDefinition, ToolResult } from "../types.js";
import { buildBashTool } from "./bash.js";

/** No registry: `run_in_background` stays refused by `bashTool.execute` in plan/ask mode. */
const bashTool = buildBashTool();

/**
 * A read-only bash, for `plan` and `ask` mode.
 *
 * Honest about what it is: a weaker guarantee than removing bash. Plan and ask keep a
 * shell because losing `git log`, `git diff` and `git show` costs most of how an agent
 * understands a repo before planning — a plan mode that cannot read history produces
 * worse plans, which defeats the point.
 *
 * What it claims: the ordinary paths to modifying the repo — write, edit, git-commit,
 * and shell redirection — are closed. What it does not claim: that a determined model
 * cannot find a read-only-looking binary with a write side effect.
 */

/** First word of an allowed command. `git` is narrowed further by GIT_SUBCOMMANDS. */
export const ALLOWED_VERBS: readonly string[] = [
  "ls",
  "cat",
  "head",
  "tail",
  "wc",
  "file",
  "find",
  "rg",
  "grep",
  "git",
  "pwd",
  "tree",
];

export const GIT_SUBCOMMANDS: readonly string[] = [
  "log",
  "diff",
  "status",
  "show",
  "branch",
  "blame",
  "ls-files",
];

/**
 * Rejected anywhere in the command, before any parsing.
 *
 * Rejection is on the whole string deliberately: an allowlist that tries to understand
 * shell grammar is a bug farm, and every one of its bugs fails open. Refusing the
 * character class outright costs some legitimate commands and cannot be talked around.
 */
const METACHARACTERS: ReadonlyArray<{ pattern: string; label: string }> = [
  { pattern: "$(", label: "command substitution ($( )" },
  { pattern: "`", label: "command substitution (backtick)" },
  { pattern: "&&", label: "command chaining (&&)" },
  { pattern: "||", label: "command chaining (||)" },
  { pattern: ">>", label: "redirection (>>)" },
  { pattern: ";", label: "command separator (;)" },
  { pattern: "|", label: "pipe (|)" },
  { pattern: "&", label: "background/chaining (&)" },
  { pattern: ">", label: "redirection (>)" },
  { pattern: "<", label: "redirection (<)" },
  { pattern: "\n", label: "newline" },
  { pattern: "\r", label: "carriage return" },
];

export interface AllowlistVerdict {
  allowed: boolean;
  reason?: string;
}

/** Decide whether a command may run under plan/ask mode. */
export function checkReadOnlyCommand(command: string): AllowlistVerdict {
  const trimmed = command.trim();
  if (!trimmed) return { allowed: false, reason: "empty command" };

  for (const { pattern, label } of METACHARACTERS) {
    if (trimmed.includes(pattern)) {
      return {
        allowed: false,
        reason:
          `refused: ${label} is not permitted in this mode. ` +
          `Run one simple read-only command at a time.`,
      };
    }
  }

  const words = trimmed.split(/\s+/);
  const verb = words[0];
  if (!ALLOWED_VERBS.includes(verb)) {
    return {
      allowed: false,
      reason:
        `refused: "${verb}" is not on the read-only allowlist. ` +
        `Permitted: ${ALLOWED_VERBS.join(", ")}.`,
    };
  }

  if (verb === "git") {
    // Skip global flags (`git -C path log`) to reach the actual subcommand. Anything
    // taking a value is not on the allowlist, so a lone `-C path` pair is the only
    // shape that matters and skipping non-flag words after a flag would be wrong.
    let i = 1;
    while (i < words.length && words[i].startsWith("-")) {
      if (words[i] === "-C" || words[i] === "-c") i++;
      i++;
    }
    const sub = words[i];
    if (!sub || !GIT_SUBCOMMANDS.includes(sub)) {
      return {
        allowed: false,
        reason:
          `refused: ${sub ? `"git ${sub}"` : "bare git"} is not a read-only git subcommand. ` +
          `Permitted: ${GIT_SUBCOMMANDS.map((s) => `git ${s}`).join(", ")}.`,
      };
    }
  }

  return { allowed: true };
}

/**
 * bash, gated by the allowlist. Same name and schema as `bashTool` on purpose: the
 * model does not need to learn a second tool, and a refusal it can read is a better
 * teacher than a missing capability it has to infer.
 */
export const readOnlyBashTool: ToolDefinition = {
  ...bashTool,
  description:
    "Execute a READ-ONLY shell command and return its stdout/stderr. " +
    `Only these commands are permitted: ${ALLOWED_VERBS.join(", ")} ` +
    `(git is limited to ${GIT_SUBCOMMANDS.join(", ")}). ` +
    "Pipes, redirection, command substitution and chaining are refused — run one simple command at a time.",
  async execute(args, ctx): Promise<ToolResult> {
    const command = String(args.command ?? "");
    const verdict = checkReadOnlyCommand(command);
    if (!verdict.allowed) {
      return { content: `Error: ${verdict.reason}`, isError: true };
    }
    return bashTool.execute(args, ctx);
  },
};
