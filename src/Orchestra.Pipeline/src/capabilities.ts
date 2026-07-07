const COMMAND_FOR_CAPABILITY: Record<string, string> = {
  bun: "bun",
  dotnet: "dotnet",
  docker: "docker",
  node: "node",
  go: "go",
  python: "python3",
};

export function commandExists(command: string): boolean {
  return Bun.which(command) !== null;
}

export function capabilityCommand(name: string): string | null {
  return COMMAND_FOR_CAPABILITY[name] ?? null;
}

export function isCapabilityProvided(name: string, provided: Set<string>): boolean {
  return provided.has(name);
}

export function isCapabilityAvailable(name: string, provided: Set<string>): boolean {
  if (!provided.has(name)) return false;
  const command = capabilityCommand(name);
  if (!command) return true;
  return commandExists(command);
}

export function missingCapabilities(names: string[], provided: Set<string>): string[] {
  return names.filter((name) => !isCapabilityAvailable(name, provided));
}
