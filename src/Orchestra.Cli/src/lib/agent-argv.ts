/** Subcommands on `orca agent`; anything else defaults to `run` for backward compat. */
const AGENT_SUBCOMMANDS = new Set(["run", "login"]);

/**
 * Rewrite `agent --prompt …` → `agent run --prompt …` so the old one-shot
 * syntax still works after agent became a command group.
 *
 * Leaves `agent login`, `agent run`, and `agent --help` unchanged.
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

  // `agent`, `agent --prompt …`, `agent --model …`, etc.
  if (!second || second.startsWith("-")) {
    return ["agent", "run", ...argv.slice(1)];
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
