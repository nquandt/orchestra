import { z } from "zod";
import type { Config } from "../types.ts";
import { CommandRegistry } from "./command-pattern.ts";
import { listJobs } from "./jobs.ts";
import { request } from "./api.ts";
import { print, error } from "./output.ts";

export interface OrcaCommandContext {
  cfg: Config;
}

const jobStatusSchema = z.object({
  id: z.string().optional(),
});

/** Shared hierarchical command registry for `orca cmd` and bunli subcommands. */
export function createOrcaCommandRegistry(): CommandRegistry<OrcaCommandContext> {
  const registry = new CommandRegistry<OrcaCommandContext>();

  registry.register("job", "list", {
    description: "List jobs",
    handler: async (ctx) => {
      await listJobs(ctx.cfg);
    },
  });

  registry.register("job", "status", {
    description: "Get job status",
    argsSchema: jobStatusSchema,
    positionalField: "id",
    handler: async (ctx, args) => {
      const jobId = args.id || ctx.cfg.jobId;
      if (!jobId) error("No job ID. Set ORCA_JOB_ID or pass an ID argument.", 2);
      const result = await request(ctx.cfg.apiUrl, `/api/jobs/${jobId}`, { token: ctx.cfg.token });
      print(result);
    },
  });

  return registry;
}

export const orcaCommands = createOrcaCommandRegistry();

/** Run a registered group/subcommand (used by bunli handlers). */
export async function runOrcaCommand(
  group: string,
  subcommand: string,
  cfg: Config,
  argv: string[] = [],
): Promise<void> {
  const result = await orcaCommands.run(group, subcommand, { cfg }, argv);
  if (result === "unknown") error(`Unknown command: ${group} ${subcommand}`, 2);
  if (result !== "ok") error(result.message, result.code === "INVALID_ARGS" ? 2 : 1);
}

/** Dispatch slash-style command text, e.g. `/job list`. */
export async function dispatchOrcaCommandText(text: string, cfg: Config): Promise<void> {
  const result = await orcaCommands.dispatch(text, { cfg });
  if (result === "not_a_command") error("Not a command (expected leading /)", 2);
  if (result === "handled") return;
  error(result.message, result.code === "INVALID_ARGS" ? 2 : 1);
}
