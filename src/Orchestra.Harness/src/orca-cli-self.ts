/**
 * How agents should invoke the Orchestra CLI in shell commands.
 *
 * Repo launchers (`./orca`, `.\orca.cmd`) set `ORCA_CLI_SELF` so dogfooding sessions
 * use the local helper instead of a global `orca` on PATH. Sandboxes and published
 * installs leave it unset and default to `orca`.
 */
export function orcaCliSelf(): string {
  const raw = process.env.ORCA_CLI_SELF?.trim();
  return raw || "orca";
}

/** Full shell command prefix + subcommand, e.g. `./orca pipeline validate`. */
export function orcaCliCommand(subcommand: string): string {
  const cmd = subcommand.trim();
  return cmd ? `${orcaCliSelf()} ${cmd}` : orcaCliSelf();
}

export function agentValidateCommand(): string {
  return orcaCliCommand("pipeline validate --context sandbox");
}

export function agentValidateDryRunCommand(): string {
  return orcaCliCommand("pipeline validate --context sandbox --dry-run");
}
