/**
 * Guards against silently-dropped flags. bunli's parser ignores any `--foo`
 * it doesn't recognize for the resolved command (see @bunli/core parseArgs),
 * so a typo'd or invented flag like `--assignedJobModel` is a silent no-op
 * instead of an error. An agent-facing CLI can't afford that: the caller
 * gets no signal that half its command had no effect.
 *
 * This walks the same command tree passed to `cli.command(...)`, resolves
 * which leaf command argv is invoking, and rejects any `--flag` on the
 * command line that isn't declared on that command (or global).
 */

type CommandNode = {
  name: string;
  options?: Record<string, unknown>;
  commands?: CommandNode[];
};

const GLOBAL_FLAG_NAMES = new Set(["help", "version", "image-mode", "format", "llms", "llms-full"]);

function flagName(token: string): string | null {
  if (!token.startsWith("--")) return null;
  const withoutDashes = token.slice(2);
  const eqIndex = withoutDashes.indexOf("=");
  return eqIndex >= 0 ? withoutDashes.slice(0, eqIndex) : withoutDashes;
}

/**
 * Validates argv against the command tree. Exits(2) with a clear message if
 * an unrecognized `--flag` is present anywhere on the matched command path.
 */
export function assertKnownFlags(tree: CommandNode[], argv: string[]): void {
  let nodes = tree;
  let current: CommandNode | undefined;
  const path: string[] = [];
  let i = 0;

  // Walk subcommand path (e.g. "task" -> "update") to find the leaf command.
  for (; i < argv.length; i++) {
    const token = argv[i];
    if (!token || token.startsWith("-")) break;
    const next = nodes.find((n) => n.name === token);
    if (!next) break;
    current = next;
    path.push(next.name);
    nodes = next.commands ?? [];
  }

  const known = new Set<string>(GLOBAL_FLAG_NAMES);
  if (current?.options) {
    for (const key of Object.keys(current.options)) known.add(key);
  }

  const unknown: string[] = [];
  let stopParsingFlags = false;
  for (; i < argv.length; i++) {
    const token = argv[i];
    if (token === "--") {
      stopParsingFlags = true;
      continue;
    }
    if (stopParsingFlags) continue;
    const name = flagName(token ?? "");
    if (name && !known.has(name)) unknown.push(`--${name}`);
  }

  if (unknown.length > 0) {
    const cmdPath = ["orca", ...path].join(" ");
    const valid = [...known].sort().map((f) => `--${f}`).join(", ");
    console.error(
      `error: unrecognized option${unknown.length > 1 ? "s" : ""} ${unknown.join(", ")} for '${cmdPath}'.\n` +
        (current ? `Valid options: ${valid}\n` : "") +
        `Run '${cmdPath} --help' to see accepted flags.`,
    );
    process.exit(2);
  }
}
