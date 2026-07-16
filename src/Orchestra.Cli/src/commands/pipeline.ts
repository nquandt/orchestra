import { defineCommand, defineGroup, option } from "@bunli/core";
import { z } from "zod";
import {
  discoverRepo,
  formatDiscoverySummary,
  runPipeline,
} from "@orchestra/pipeline";
import type { PipelineContext } from "@orchestra/pipeline";
import { tmpdir } from "node:os";
import { join } from "node:path";

const contextOption = option(z.enum(["sandbox", "ci", "auto"]).optional(), {
  description: "Execution context (default: auto)",
});

const toolsDirOption = option(z.string().optional(), {
  description:
    "Provision missing capabilities (e.g. dotnet) into this directory. Defaults to a temp dir in the sandbox context; pass --no-provision to disable.",
});

const noProvisionOption = option(z.boolean().optional(), {
  description: "Skip capability provisioning (steps with missing capabilities are skipped)",
});

/** Sandbox context provisions by default: the worker pre-push gate does, and
 * `orca pipeline validate --context sandbox` (the documented agent command)
 * must behave the same. Local/auto runs stay non-provisioning unless asked. */
function resolveToolsDir(flags: {
  context?: string;
  "tools-dir"?: string;
  "no-provision"?: boolean;
}): string | undefined {
  if (flags["no-provision"]) return undefined;
  if (flags["tools-dir"]) return flags["tools-dir"];
  if (flags.context === "sandbox") return join(tmpdir(), "orca-tools");
  return undefined;
}

const run = defineCommand({
  name: "run",
  description: "Run a pipeline workflow from .orchestra/pipeline.yaml — usage: orca pipeline run [workflow]",
  options: {
    context: contextOption,
    "repo-dir": option(z.string().optional(), { description: "Repo root (default: cwd)" }),
    "tools-dir": toolsDirOption,
    "no-provision": noProvisionOption,
    ...({ "dry-run": option(z.boolean().optional(), { description: "Resolve only; do not execute steps" }) } as const),
  },
  handler: async ({ flags, positional }) => {
    const workflow = positional[0] ?? "validate";
    const result = await runPipeline({
      workflow,
      context: flags.context as PipelineContext | undefined,
      repoDir: flags["repo-dir"],
      toolsDir: resolveToolsDir(flags),
      dryRun: flags["dry-run"],
    });
    if (result.message) {
      if (result.success) console.log(result.message);
      else console.error(result.message);
    }
    process.exit(result.exitCode);
  },
});

const dryRun = defineCommand({
  name: "dry-run",
  description: "Show what would run — usage: orca pipeline dry-run [workflow]",
  options: {
    context: contextOption,
    "repo-dir": option(z.string().optional(), { description: "Repo root (default: cwd)" }),
  },
  handler: async ({ flags, positional }) => {
    const workflow = positional[0] ?? "validate";
    const result = await runPipeline({
      workflow,
      context: flags.context as PipelineContext | undefined,
      repoDir: flags["repo-dir"],
      dryRun: true,
    });
    if (result.message) console.log(result.message);
    process.exit(result.exitCode);
  },
});

const validate = defineCommand({
  name: "validate",
  description: "Run the validate workflow from .orchestra/pipeline.yaml — usage: orca pipeline validate",
  options: {
    context: contextOption,
    "repo-dir": option(z.string().optional(), { description: "Repo root (default: cwd)" }),
    "tools-dir": toolsDirOption,
    "no-provision": noProvisionOption,
    ...({ "dry-run": option(z.boolean().optional(), { description: "Resolve only; do not execute steps" }) } as const),
  },
  handler: async ({ flags }) => {
    const result = await runPipeline({
      workflow: "validate",
      context: flags.context as PipelineContext | undefined,
      repoDir: flags["repo-dir"],
      toolsDir: resolveToolsDir(flags),
      dryRun: flags["dry-run"],
    });
    if (result.message) {
      if (result.success) console.log(result.message);
      else console.error(result.message);
    }
    process.exit(result.exitCode);
  },
});

const discover = defineCommand({
  name: "discover",
  description: "Show discovered toolchain markers and inferred capabilities",
  options: {
    "repo-dir": option(z.string().optional(), { description: "Repo root (default: cwd)" }),
  },
  handler: async ({ flags }) => {
    const repoDir = flags["repo-dir"] ?? process.cwd();
    const summary = formatDiscoverySummary(discoverRepo(repoDir));
    console.log(summary);
  },
});

export default defineGroup({
  name: "pipeline",
  description: "Run .orchestra/pipeline.yaml workflows (validate, deploy, …)",
  commands: [run, dryRun, validate, discover],
});
