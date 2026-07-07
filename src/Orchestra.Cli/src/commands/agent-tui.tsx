import { defineCommand, option } from "@bunli/core";
import { z } from "zod";
import { AgentTuiApp } from "../agent-tui/App.tsx";

export default defineCommand({
  name: "tui",
  description: "Interactive terminal UI for the local coding agent",
  tui: {
    renderer: {
      bufferMode: "alternate",
      useMouse: true,
    },
  },
  options: {
    prompt: option(z.string().optional(), { description: "Optional initial prompt" }),
    model: option(z.string().optional(), { description: "Foundry deployment id to use" }),
    cwd: option(z.string().optional(), { description: "Working directory (default: current directory)" }),
    autonomous: option(z.boolean().default(false), {
      description: "Autonomous mode (auto-continue)",
      argumentKind: "flag",
    }),
    "scratch-dir": option(z.string().optional(), { description: "Scratch directory (default: .orchestra)" }),
    remote: option(z.boolean().default(false), {
      description: "Connect to a remote cloud job (not yet implemented)",
      argumentKind: "flag",
    }),
  },
  render: ({ flags }) => (
    <AgentTuiApp
      prompt={flags.prompt}
      cwd={flags.cwd}
      model={flags.model}
      autonomous={flags.autonomous}
      scratchDir={flags["scratch-dir"]}
    />
  ),
  handler: async ({ flags }) => {
    if (flags.remote) {
      console.error("Remote agent sessions are not implemented yet. Use the web UI or `orca job` commands.");
      process.exitCode = 2;
      return;
    }
    if (!process.stdin.isTTY) {
      console.log('TUI requires an interactive terminal. Use: orca agent run --prompt "..."');
      process.exitCode = 2;
    }
  },
});
