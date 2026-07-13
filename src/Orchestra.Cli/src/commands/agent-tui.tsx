import { defineCommand, option } from "@bunli/core";
import { z } from "zod";
import { AgentTuiApp, type RemoteTuiConfig } from "../agent-tui/App.tsx";
import { PreflightErrorScreen } from "../agent-tui/PreflightErrorScreen.tsx";
import { getConfig } from "../lib/config.ts";
import { runRemotePreflight } from "../lib/remote-preflight.ts";

/** Resolve --remote into session config, or an error message for the handler to print. */
function resolveRemote(flags: { remote?: boolean; cwd?: string }): { config?: RemoteTuiConfig; error?: string } {
  if (!flags.remote) return {};
  const cfg = getConfig();
  if (!cfg.apiUrl) {
    return { error: "Remote sessions need the Orchestra API. Set ORCA_API_URL (and run `orca login`)." };
  }
  try {
    const { repoUrl, branch } = runRemotePreflight(flags.cwd ?? process.cwd());
    return { config: { apiUrl: cfg.apiUrl, repoUrl, branch } };
  } catch (err) {
    return { error: (err as Error).message };
  }
}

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
      description: "Run the session on a cloud sandbox (requires a pushed feature branch)",
      argumentKind: "flag",
    }),
  },
  render: ({ flags }) => {
    // In interactive terminals bunli runs `render` only (handler is the non-TTY
    // path), so preflight failures must render as a TUI screen — an empty
    // fragment here means a blank alternate-screen buffer.
    if (flags.remote && flags.autonomous) {
      return <PreflightErrorScreen message="--remote runs interactive sessions; use `orca job create` for autonomous cloud jobs." />;
    }
    const remote = resolveRemote(flags);
    if (remote.error) {
      return <PreflightErrorScreen message={remote.error} />;
    }
    return (
      <AgentTuiApp
        prompt={flags.prompt}
        cwd={flags.cwd}
        model={flags.model}
        autonomous={flags.autonomous}
        scratchDir={flags["scratch-dir"]}
        remote={remote.config}
      />
    );
  },
  handler: async ({ flags }) => {
    if (flags.remote && flags.autonomous) {
      console.error("--remote runs interactive sessions; use `orca job create` for autonomous cloud jobs.");
      process.exitCode = 2;
      return;
    }
    if (flags.remote) {
      const remote = resolveRemote(flags);
      if (remote.error) {
        console.error(remote.error);
        process.exitCode = 2;
        return;
      }
    }
    if (!process.stdin.isTTY) {
      console.log('TUI requires an interactive terminal. Use: orca agent run --prompt "..."');
      process.exitCode = 2;
    }
  },
});
