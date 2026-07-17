import { defineCommand, defineGroup, option } from "@bunli/core";
import { z } from "zod";
import {
  discoverRepo,
  formatDiscoverySummary,
  provisionPipeline,
  resolveSandboxToolsDir,
  runPipeline,
} from "@orchestra/pipeline";
import type { PipelineContext } from "@orchestra/pipeline";

const contextOption = option(z.enum(["sandbox", "ci", "auto"]).optional(), {
  description: "Execution context (default: auto)",
});

const run = defineCommand({
  name: "run",
  description: "Run a pipeline workflow from .orchestra/pipeline.yaml — usage: orca pipeline run [workflow]",
  options: {
    context: contextOption,
    "repo-dir": option(z.string().optional(), { description: "Repo root (default: cwd)" }),
    ...({ "dry-run": option(z.boolean().optional(), { description: "Resolve only; do not execute steps" }) } as const),
  },
  handler: async ({ flags, positional }) => {
    const workflow = positional[0] ?? "validate";
    const result = await runPipeline({
      workflow,
      context: flags.context as PipelineContext | undefined,
      repoDir: flags["repo-dir"],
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
    ...({ "dry-run": option(z.boolean().optional(), { description: "Resolve only; do not execute steps" }) } as const),
  },
  handler: async ({ flags }) => {
    const result = await runPipeline({
      workflow: "validate",
      context: flags.context as PipelineContext | undefined,
      repoDir: flags["repo-dir"],
      dryRun: flags["dry-run"],
    });
    if (result.message) {
      if (result.success) console.log(result.message);
      else console.error(result.message);
    }
    process.exit(result.exitCode);
  },
});

const provision = defineCommand({
  name: "provision",
  description:
    "Install missing pipeline capabilities (dotnet, node, python) into the sandbox tools directory — usage: orca pipeline provision",
  options: {
    context: option(z.enum(["sandbox", "ci"]).optional(), {
      description: "Context whose capabilities to provision (default: sandbox)",
    }),
    "repo-dir": option(z.string().optional(), { description: "Repo root (default: cwd)" }),
    "tools-dir": option(z.string().optional(), {
      description: `Install directory (default: ${resolveSandboxToolsDir()})`,
    }),
  },
  handler: async ({ flags }) => {
    const result = await provisionPipeline({
      context: (flags.context as PipelineContext | undefined) ?? "sandbox",
      repoDir: flags["repo-dir"],
      toolsDir: flags["tools-dir"],
      onLog: (message) => console.error(`[provision] ${message}`),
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
  commands: [run, dryRun, validate, provision, discover],
});
