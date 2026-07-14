# Local Agent TUI — `orca agent`

> Interactive terminal UI for multi-turn local coding sessions. Thin shell over `@orchestra/agent-client`.

## Entry points

| Command | When | Behavior |
|---------|------|----------|
| `orca agent` | TTY stdin/stdout | Opens TUI (`agent tui`) |
| `orca agent` | Non-TTY | Routes to `agent run` (prints help if no prompt) |
| `orca agent tui` | Explicit alias | Same as TTY default |
| `orca agent run` | Scripts / CI | One-shot or multi-turn headless run |
| `orca agent login` | Setup | Writes `~/.orca/azure-foundry.config.json` |

Argv routing lives in `src/Orchestra.Cli/src/lib/agent-argv.ts`.

## TUI flags

```
orca agent tui [options]

  --prompt       Optional initial message
  --model        Foundry deployment id
  --cwd          Working directory (default: current directory)
  --autonomous   Auto-continue like cloud worker (default: interactive)
  --scratch-dir  Scratch directory (default: .orchestra)
  --remote [br]  Run the session on a cloud sandbox on branch [br] (created/pulled as needed)
```

## Layout

Fullscreen alternate buffer (`bufferMode: "alternate"` in CLI config). Native terminal mouse selection does not work in the alternate buffer — use `/copy`, `/copys`, or `/copya` to copy transcript text to the system clipboard.

```
┌─ Orchestra Agent ─────────────────────────────────────────────────┐
│ You: Fix the failing test in TaskRepository                       │
│ Assistant: I'll look at the test file…▌                          │
│ ⚙ bash: dotnet test …                                             │
├───────────────────────────────────────────────────────────────────┤
│ > _                                                               │
├───────────────────────────────────────────────────────────────────┤
│ idle · cwd: ~/personal/orchestra · Ctrl+C abort · /exit quit    │
└───────────────────────────────────────────────────────────────────┘
```

Implementation: `src/Orchestra.Cli/src/agent-tui/App.tsx` using `@bunli/tui` / OpenTUI JSX.

## Keyboard

| Key / input | Action |
|-------------|--------|
| Enter | Submit follow-up when status is `idle`, `needs_human`, or `stopped` |
| PgUp / PgDn | Scroll transcript (works while input is focused) |
| Ctrl+U / Ctrl+D | Scroll transcript up / down |
| Mouse wheel / trackpad | Scroll transcript when pointer is over it (`useMouse` enabled for agent TUI) |
| Ctrl+C | `session.abort()` then exit |
| `/exit` | Quit session |
| `/copy` | Copy latest assistant reply to clipboard |
| `/copys` | Copy simplified chat (user + assistant only) to clipboard |
| `/copya` | Copy full transcript (includes tools/system) to clipboard |
| `/model <id>` | Switch Foundry deployment mid-session |
| `/models` | List available deployments |
| `/help` | Show slash commands |
| `/continue` | Resume the active task with an explicit continuation prompt |
| `/new` | Start a fresh agent session |
| `/reload` | Reload and resume the active session |

Launch with a specific model: `orca agent --model <deployment-id>` (default: `gpt-5.4-nano`).

## Slash command dispatch

TUI slash commands use the shared `/command (args)` grammar from [`command-pattern.md`](command-pattern.md):

- **Parser + registry:** `src/Orchestra.Cli/src/lib/command-pattern.ts` (`parseCommandText`, `SlashCommandRegistry`)
- **TUI handlers:** `src/Orchestra.Cli/src/agent-tui/tui-commands.ts` (registers `model`, `continue`, `new`, `reload`, `copy`, …)
- **Input loop:** `App.tsx` calls `dispatchTuiCommand()` before sending text to the agent

Aliases (`/copys`, `/copya`, `/commitf`, `/commitq`) inject argv flags before dispatch. `/commit` drafts a message via a one-shot agent from the staged diff; `/commit q` uses the instant heuristic. Plain `continue` / `yes` chat input is **not** steered — use `/continue`. Regular chat input (no leading `/`) is forwarded to the agent as a follow-up.

## Session logs

Every local session is persisted under `~/.orca/sessions/<id>/`:

| File | Contents |
|------|----------|
| `session.log` | Human-readable timestamped log (errors, harness messages) |
| `events.jsonl` | Full harness event stream (one JSON object per line) |
| `memory.json` | Latest rolling `SessionMemory` snapshot (for `/reload`) |
| `transcript.json` | Final transcript snapshot on exit |
| `meta.json` | Session id, cwd, model, status, timestamps |

The TUI shows the session path in the header and status bar. After closing, inspect the latest session:

```bash
ls -lt ~/.orca/sessions | head
cat ~/.orca/sessions/<id>/session.log
```

## Session wiring

```typescript
import { createLocalSession } from "@orchestra/agent-client";

const session = createLocalSession({
  prompt: initialPrompt,
  mode: "interactive", // or "autonomous"
  onEvent: () => setTranscript(session.getTranscript()),
});
await session.start();
await session.submitFollowUp(text);
await session.abort();
```

Transcript state comes from `event-reducer.ts` in `@orchestra/agent-client` — same reducer future Tauri and `--remote` clients will use.

## Headless alternative

For scripts and pipes:

```bash
orca agent run --prompt "list files" [--prompt-file path] [--json-events] [--autonomous] [--max-turns N]
```

Configure Foundry first: `orca agent login` or project-local `azure-foundry.config.json`.

**Config precedence (local):** `~/.orca/azure-foundry.config.json` from `orca agent login` wins over repo `.env` `FOUNDRY_*` vars (Bun auto-loads `.env` in cwd). Worker sandboxes still use injected env vars when `JOB_ID` is set.

## Dependencies

TUI-only deps (`@bunli/tui`, `@bunli/runtime`, `react`) are isolated to the `agent tui` command path. Headless `orca` commands do not load OpenTUI.

## `--remote`

`orca agent tui --remote [branch]` runs the agent loop on a cloud sandbox via `createRemoteSession()` from `@orchestra/agent-client` — same TUI shell, different session factory. The local preflight (`src/lib/remote-preflight.ts`) is **read-only**: it names the session branch (explicit argument → that branch; current feature branch; or a generated `remote/<timestamp>` when on the trunk) and surfaces warnings about local state the session won't include (dirty tree, unpushed commits, branch not on origin). All git mutation happens in the sandbox: the worker bootstrap clones the branch if it exists on origin, or creates it from the trunk and pushes it. Preflight errors (not a repo, no origin, trunk named explicitly) render as an in-TUI screen (bunli runs `render` only in interactive terminals — never print-and-exit from the handler). Remote sessions add `/pr` (open a pull request for the session branch) and disable local-only commands (`/model`, `/models`, `/commit`, `/validate`). See [agent-clients.md](agent-clients.md) and [openspecs/remote-sessions.md](openspecs/remote-sessions.md).

## Related docs

- [cli.md](cli.md) — full `orca` command surface
- [agent-harness.md](agent-harness.md) — harness loop under the client
- [agent-clients.md](agent-clients.md) — client API for TUI, Tauri, remote
