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

/** `path` overrides the lookup PATH — pass the provisioned env's PATH so
 * capabilities installed into toolsDir (e.g. dotnet) count as available. */
export function commandExists(command: string, path?: string): boolean {
  return Bun.which(command, path ? { PATH: path } : undefined) !== null;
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
