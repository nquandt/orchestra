const COMMAND_FOR_CAPABILITY: Record<string, string> = {
  bun: "bun",
  dotnet: "dotnet",
  docker: "docker",
  node: "node",
  npm: "npm",
  go: "go",
  python: "python3",
  rust: "cargo",
};

/**
 * Bun ships a `node` shim on an internal fallback path and `Bun.which` finds it.
 *
 * `/usr/local/bun-node-fallback-bin/node` is bun pretending to be node. It is not
 * on the shell's PATH, so a real command in a real shell never sees it — but
 * `Bun.which("node")` returns it happily, and that answer is a lie for our
 * purposes: it made provisioning conclude node was already installed, skip the
 * install, *also* drop npm from the required set on the grounds that "npm ships
 * with node", and then report success. The agent's next `npm install` died with
 * "command not found" and there was no provisioning log to explain why.
 *
 * The shim is also not a substitute: it provides no npm, no npx, and no
 * node_modules resolution for a repo that wants them.
 */
const BUN_NODE_FALLBACK = "bun-node-fallback-bin";

/**
 * Is this command actually runnable by a shell?
 *
 * `path` overrides the lookup PATH — pass the provisioned env's PATH so
 * capabilities installed into toolsDir (e.g. dotnet) count as available.
 */
export function commandExists(command: string, path?: string): boolean {
  const found = Bun.which(command, path ? { PATH: path } : undefined);
  if (found === null) return false;
  // Normalize separators so the check holds if this ever runs on Windows.
  return !found.replace(/\\/g, "/").includes(`/${BUN_NODE_FALLBACK}/`);
}

export function capabilityCommand(name: string): string | null {
  return COMMAND_FOR_CAPABILITY[name] ?? null;
}

export function isCapabilityProvided(name: string, provided: Set<string>): boolean {
  return provided.has(name);
}

export function isCapabilityAvailable(name: string, provided: Set<string>, path?: string): boolean {
  if (!provided.has(name)) return false;
  const command = capabilityCommand(name);
  if (!command) return true;
  return commandExists(command, path);
}

export function missingCapabilities(names: string[], provided: Set<string>, path?: string): string[] {
  return names.filter((name) => !isCapabilityAvailable(name, provided, path));
}
