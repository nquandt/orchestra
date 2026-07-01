import { defineCommand, option } from "@bunli/core";
import { z } from "zod";
import { createSession, resolveModel, RateLimitError } from "@orchestra/agent";

export default defineCommand({
  name: "agent",
  description: "Run the orchestra coding agent for a one-shot prompt (TUI mode coming soon)",
  options: {
    prompt: option(z.string().optional(), { description: "Prompt to run" }),
    model: option(z.string().optional(), { description: "Foundry deployment id to use" }),
    cwd: option(z.string().optional(), { description: "Working directory (default: current directory)" }),
  },
  handler: async ({ flags }) => {
    if (!flags.prompt) {
      console.log("TUI mode coming soon — pass --prompt \"<text>\" for a one-shot run.");
      return;
    }

    const { client, model } = await resolveModel(flags.model);
    const session = createSession({ cwd: flags.cwd ?? process.cwd(), model, client });

    session.subscribe((event) => {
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
        default:
          break;
      }
    });

    try {
      await session.prompt(flags.prompt);
      console.log();
    } catch (err) {
      if (err instanceof RateLimitError) {
        console.error(`Rate limited (retryAfterMs=${err.retryAfterMs ?? "unknown"}): ${err.message}`);
        process.exitCode = 3;
        return;
      }
      console.error(`Error: ${(err as Error).message}`);
      process.exitCode = 1;
    }
  },
});
