/** Subcommands on `orca agent`; anything else routes by TTY. */
const AGENT_SUBCOMMANDS = new Set(["run", "login", "tui"]);

function isTty(): boolean {
  return Boolean(process.stdin.isTTY && process.stdout.isTTY);
}

/**
 * Rewrite argv for agent group:
 * - `agent` in TTY → `agent tui`
 * - `agent` non-TTY → `agent run` (shows help if no prompt)
 * - `agent --prompt …` → `agent run --prompt …` (backward compat)
 */
export function normalizeAgentArgv(argv: string[]): string[] {
  if (argv[0] !== "agent") return argv;

  const second = argv[1];
  if (second && !second.startsWith("-") && AGENT_SUBCOMMANDS.has(second)) {
    return argv;
  }

  if (second === "--help" || second === "-h" || second === "help") {
    return argv;
  }

  if (!second || second.startsWith("-")) {
    const target = isTty() ? "tui" : "run";
    return ["agent", target, ...argv.slice(1)];
  }

  return argv;
}

/** Mutate process.argv in place when agent defaults apply. */
export function applyAgentArgvDefaults(): void {
  const argv = process.argv.slice(2);
  const normalized = normalizeAgentArgv(argv);
  if (normalized.length !== argv.length || normalized.some((v, i) => v !== argv[i])) {
    process.argv = [...process.argv.slice(0, 2), ...normalized];
  }
}
