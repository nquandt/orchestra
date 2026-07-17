#!/usr/bin/env bun
/**
 * CLI for @orchestra/pipeline — invoked as `orchestra-pipeline` or via `bunx @jsr/orchestra__pipeline`.
 *
 *   orchestra-pipeline run [workflow] [--context sandbox|ci|auto] [--dry-run]
 *   orchestra-pipeline dry-run [workflow] [--context ...]
 *   orchestra-pipeline provision [--context sandbox|ci] [--repo-dir PATH] [--tools-dir PATH]
 */

import { runPipeline } from "./runner.ts";
import { discoverRepo, formatDiscoverySummary } from "./discover.ts";
import { provisionPipeline } from "./provision.ts";
import type { PipelineContext } from "./types.ts";

function usage(): void {
  console.log(`orchestra-pipeline — Orchestra pipeline contract runner

Usage:
  orchestra-pipeline run [workflow] [--context sandbox|ci|auto] [--repo-dir PATH] [--dry-run]
  orchestra-pipeline dry-run [workflow] [--context sandbox|ci|auto] [--repo-dir PATH]
  orchestra-pipeline provision [--context sandbox|ci] [--repo-dir PATH] [--tools-dir PATH]
  orchestra-pipeline discover [--repo-dir PATH]

Defaults: workflow=validate, context=auto, repo-dir=cwd

Examples:
  orchestra-pipeline run validate --context ci
  orchestra-pipeline dry-run validate --context sandbox
  orchestra-pipeline provision --context sandbox
`);
}

function parseArgs(argv: string[]): {
  command: string | null;
  workflow: string;
  context?: PipelineContext;
  repoDir?: string;
  toolsDir?: string;
  dryRun: boolean;
  help: boolean;
} {
  const args = [...argv];
  let command: string | null = null;
  if (args.length > 0 && !args[0]!.startsWith("-")) {
    command = args.shift() ?? null;
  }

  let workflow = "validate";
  let context: PipelineContext | undefined;
  let repoDir: string | undefined;
  let toolsDir: string | undefined;
  let dryRun = command === "dry-run";
  let help = false;

  if (command === "run" && args.length > 0 && !args[0]!.startsWith("-")) {
    workflow = args.shift()!;
  } else if (command === "dry-run" && args.length > 0 && !args[0]!.startsWith("-")) {
    workflow = args.shift()!;
  }

  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a === "--help" || a === "-h") help = true;
    else if (a === "--dry-run") dryRun = true;
    else if (a === "--context") context = args[++i] as PipelineContext;
    else if (a === "--repo-dir") repoDir = args[++i];
    else if (a === "--tools-dir") toolsDir = args[++i];
    else {
      console.error(`Unknown argument: ${a}`);
      help = true;
    }
  }

  return { command, workflow, context, repoDir, toolsDir, dryRun, help };
}

async function main(): Promise<number> {
  const { command, workflow, context, repoDir, toolsDir, dryRun, help } = parseArgs(process.argv.slice(2));

  if (
    help ||
    !command ||
    (command !== "run" && command !== "dry-run" && command !== "discover" && command !== "provision")
  ) {
    usage();
    return help ? 0 : 1;
  }

  if (command === "discover") {
    const root = repoDir ?? process.cwd();
    console.log(formatDiscoverySummary(discoverRepo(root)));
    return 0;
  }

  if (command === "provision") {
    const result = await provisionPipeline({
      context: context ?? "sandbox",
      repoDir,
      toolsDir,
      onLog: (message) => console.error(`[provision] ${message}`),
    });
    if (result.message) {
      if (result.success) console.log(result.message);
      else console.error(result.message);
    }
    return result.exitCode;
  }

  const result = await runPipeline({ workflow, context, repoDir, dryRun });
  if (result.message) {
    console.error(result.message);
  }
  return result.exitCode;
}

main()
  .then((code) => process.exit(code))
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });
