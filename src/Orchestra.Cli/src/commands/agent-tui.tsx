import { defineCommand, option } from "@bunli/core";
import { z } from "zod";
import { AgentTuiApp, type RemoteTuiConfig } from "../agent-tui/App.tsx";
import { PreflightErrorScreen } from "../agent-tui/PreflightErrorScreen.tsx";
import { getConfig } from "../lib/config.ts";
import { runRemotePreflight } from "../lib/remote-preflight.ts";

/** Resolve --remote [branch] / --attach <id> into session config, or an error message to render. */
function resolveRemote(
  flags: { remote?: boolean; attach?: boolean; cwd?: string },
  positional: string[] = [],
): { config?: RemoteTuiConfig; error?: string } {
  if (!flags.remote && !flags.attach) return {};
  const cfg = getConfig();
  if (!cfg.apiUrl) {
    return { error: "Remote sessions need the Orchestra API. Set ORCA_API_URL (and run `orca login`)." };
  }
  if (flags.attach) {
    // `orca agent tui --attach <id>` — reconnect to a running session. Needs no
    // local git state at all (origin-only branch model); just auth + the id.
    const attachId = positional[0]?.trim();
    if (!attachId) {
      return { error: "Pass the session id: orca agent tui --attach <id>  (find it with `orca session list`)" };
    }
    return { config: { apiUrl: cfg.apiUrl, attachId } };
  }
  try {
    // `orca agent tui --remote [branch]` — the first positional is the session
    // branch; created from HEAD if missing, checked out + pulled if it exists.
    const { repoUrl, branch, note } = runRemotePreflight(flags.cwd ?? process.cwd(), positional[0]);
    return { config: { apiUrl: cfg.apiUrl, repoUrl, branch, note } };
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
      description:
        "Run the session on a cloud sandbox. Optional first argument names the session branch (created from HEAD if missing, pulled if it exists); otherwise the current branch is used, or a remote/<timestamp> branch is created from the trunk.",
      argumentKind: "flag",
    }),
    attach: option(z.boolean().default(false), {
      description:
        "Reconnect to a running remote session by id (see `orca session list`); replays the transcript and resumes live.",
      argumentKind: "flag",
    }),
  },
  render: ({ flags, positional }) => {
    // In interactive terminals bunli runs `render` only (handler is the non-TTY
    // path), so preflight failures must render as a TUI screen — an empty
    // fragment here means a blank alternate-screen buffer.
    if ((flags.remote || flags.attach) && flags.autonomous) {
      return <PreflightErrorScreen message="--remote runs interactive sessions; use `orca job create` for autonomous cloud jobs." />;
    }
    const remote = resolveRemote(flags, positional);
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
    if ((flags.remote || flags.attach) && flags.autonomous) {
      console.error("--remote runs interactive sessions; use `orca job create` for autonomous cloud jobs.");
      process.exitCode = 2;
      return;
    }
    if ((flags.remote || flags.attach) && !process.stdin.isTTY) {
      console.error("Remote sessions require an interactive terminal.");
      process.exitCode = 2;
      return;
    }
    if (!process.stdin.isTTY) {
      console.log('TUI requires an interactive terminal. Use: orca agent run --prompt "..."');
      process.exitCode = 2;
    }
  },
});
