import { defineCommand, option } from "@bunli/core";
import { z } from "zod";
import { readFileSync } from "node:fs";
import { createLocalSession } from "@orchestra/agent-client";
import { RateLimitError } from "@orchestra/agent";

export default defineCommand({
  name: "run",
  description: "Run the orchestra coding agent for a one-shot or multi-turn prompt",
  options: {
    prompt: option(z.string().optional(), { description: "Prompt to run" }),
    "prompt-file": option(z.string().optional(), { description: "Read prompt from file" }),
    model: option(z.string().optional(), { description: "Foundry deployment id to use" }),
    cwd: option(z.string().optional(), { description: "Working directory (default: current directory)" }),
    autonomous: option(z.boolean().default(false), {
      description: "Autonomous mode (auto-continue like cloud worker)",
      argumentKind: "flag",
    }),
    "json-events": option(z.boolean().default(false), {
      description: "Emit harness events as JSON lines",
      argumentKind: "flag",
    }),
    "max-turns": option(z.coerce.number().optional(), { description: "Max follow-up turns (0 = one-shot only)" }),
  },
  handler: async ({ flags }) => {
    const promptText =
      flags.prompt ??
      (flags["prompt-file"] ? readFileSync(flags["prompt-file"], "utf-8") : undefined);

    if (!promptText) {
      console.log(
        'Pass --prompt "<text>" or --prompt-file <path>. Configure Foundry with: orca agent login',
      );
      return;
    }

    const session = createLocalSession({
      prompt: promptText,
      cwd: flags.cwd,
      model: flags.model,
      mode: flags.autonomous ? "autonomous" : "interactive",
      jsonEvents: flags["json-events"],
      maxFollowUps: flags["max-turns"] ?? 0,
      onEvent: flags["json-events"]
        ? undefined
        : (event) => {
            if (event.type === "message_update") {
              const delta = event.assistantMessageEvent?.delta;
              if (delta) process.stdout.write(delta);
            } else if (event.type === "tool_execution_start") {
              console.log(`\n[tool] ${event.toolName}(${JSON.stringify(event.args)})`);
            } else if (event.type === "tool_execution_end") {
              console.log(`[tool result] ${event.result.slice(0, 2000)}`);
            }
          },
    });

    try {
      const code = await session.run();
      if (!flags["json-events"]) {
        console.log();
        if (session.sessionDir) {
          console.error(`Session log: ${session.sessionDir}/session.log`);
        }
      }
      process.exitCode = code;
    } catch (err) {
      if (err instanceof RateLimitError) {
        console.error(`Rate limited (retryAfterMs=${err.retryAfterMs ?? "unknown"}): ${err.message}`);
        process.exitCode = 3;
        return;
      }
      const message = (err as Error).message;
      if (message.includes("Foundry config not found")) {
        console.error(`Error: ${message}`);
        console.error('Run "orca agent login" to configure ~/.orca/azure-foundry.config.json');
        process.exitCode = 2;
        return;
      }
      console.error(`Error: ${message}`);
      process.exitCode = 1;
    }
  },
});
