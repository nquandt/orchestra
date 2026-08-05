#!/usr/bin/env bun
import { readFileSync } from "node:fs";
import { createSession, resolveModel } from "./session.js";
import { RateLimitError } from "./provider/errors.js";
import { serveAcpOverStdio } from "./acp/server.js";
import { ScriptedProvider, type ScriptStep } from "./provider/scripted-provider.js";
import { TEST_MODEL } from "./provider/test-model.js";
import type { ModelProvider } from "./provider/model-provider.js";
import type { ModelInfo } from "./types.js";

interface Flags {
  prompt?: string;
  promptFile?: string;
  cwd: string;
  model?: string;
  maxTurns: number;
  jsonEvents: boolean;
  maxSteps?: number;
  systemPrompt?: string;
  scriptedProvider?: string;
}

function parseArgs(argv: string[]): { command: string; flags: Flags } {
  const command = argv[0] ?? "run";
  const flags: Flags = { cwd: process.cwd(), maxTurns: 1, jsonEvents: false };
  for (let i = 1; i < argv.length; i++) {
    const arg = argv[i];
    switch (arg) {
      case "--prompt":
        flags.prompt = argv[++i];
        break;
      case "--prompt-file":
        flags.promptFile = argv[++i];
        break;
      case "--cwd":
        flags.cwd = argv[++i];
        break;
      case "--model":
        flags.model = argv[++i];
        break;
      case "--max-turns":
        flags.maxTurns = Number(argv[++i]);
        break;
      case "--json-events":
        flags.jsonEvents = true;
        break;
      case "--pretty":
        flags.jsonEvents = false;
        break;
      case "--max-steps":
        flags.maxSteps = Number(argv[++i]);
        break;
      case "--system-prompt-file":
        flags.systemPrompt = readFileSync(argv[++i], "utf-8");
        break;
      case "--scripted-provider":
        flags.scriptedProvider = argv[++i];
        break;
      default:
        break;
    }
  }
  return { command, flags };
}

async function run(flags: Flags): Promise<number> {
  const promptText = flags.prompt ?? (flags.promptFile ? readFileSync(flags.promptFile, "utf-8") : undefined);
  if (!promptText) {
    console.error("Error: --prompt or --prompt-file is required");
    return 1;
  }

  const { client, model } = await resolveModel(flags.model);
  const session = createSession({ cwd: flags.cwd, model, client });

  session.subscribe((event) => {
    if (flags.jsonEvents) {
      console.log(JSON.stringify(event));
      return;
    }
    switch (event.type) {
      case "message_update":
        process.stdout.write(event.assistantMessageEvent.delta);
        break;
      case "tool_execution_start":
        console.log(`\n[tool] ${event.toolName}(${JSON.stringify(event.args)})`);
        break;
      case "tool_execution_end":
        console.log(`[tool result] ${event.result.slice(0, 2000)}`);
        break;
      case "agent_end":
        if (event.isError) console.error(`\n[error] ${event.error}`);
        break;
      default:
        break;
    }
  });

  try {
    await session.prompt(promptText);
    console.log();
    return promptText.includes("[[[ORCHESTRA:NEEDS_HUMAN]]]") ? 2 : 0;
  } catch (err) {
    if (err instanceof RateLimitError) {
      console.error(`Rate limited (retryAfterMs=${err.retryAfterMs ?? "unknown"}): ${err.message}`);
      return 3;
    }
    console.error(`Error: ${(err as Error).message}`);
    return 1;
  }
}

/**
 * Serve this agent over ACP on stdio.
 *
 * `--scripted-provider <file>` is a test seam, not a feature: it loads a
 * `ScriptStep[]` JSON file and runs `ScriptedProvider` instead of Foundry, so the
 * parity suite can drive the *same* script through the in-process executor and through
 * this subprocess and assert the two event streams are equal. Without it the parity
 * gate would need a live model, which makes it non-deterministic and unrunnable in CI.
 */
async function acp(flags: Flags): Promise<number> {
  let provider: ModelProvider | undefined;
  let model: ModelInfo | undefined;
  if (flags.scriptedProvider) {
    const script = JSON.parse(readFileSync(flags.scriptedProvider, "utf-8")) as ScriptStep[];
    provider = new ScriptedProvider(script);
    model = TEST_MODEL;
  }

  return serveAcpOverStdio({
    defaultCwd: flags.cwd,
    requestedModel: flags.model,
    maxSteps: flags.maxSteps,
    systemPrompt: flags.systemPrompt,
    provider,
    model,
  });
}

async function main(): Promise<void> {
  const { command, flags } = parseArgs(process.argv.slice(2));
  if (command === "run") {
    process.exitCode = await run(flags);
    return;
  }
  if (command === "acp") {
    process.exitCode = await acp(flags);
    return;
  }
  console.error(
    `Unknown command "${command}". Usage:\n` +
      `  orchestra-agent run --prompt "<text>" [--json-events]\n` +
      `  orchestra-agent acp [--cwd <dir>] [--model <id>]   # Agent Client Protocol over stdio`,
  );
  process.exitCode = 1;
}

void main();
