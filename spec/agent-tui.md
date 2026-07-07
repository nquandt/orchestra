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
  --remote       Placeholder — prints "not implemented" (future cloud relay)
```

## Layout

Fullscreen alternate buffer (`bufferMode: "alternate"` in CLI config).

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
| `/model <id>` | Switch Foundry deployment mid-session |
| `/models` | List available deployments |
| `/help` | Show slash commands |

Launch with a specific model: `orca agent --model <deployment-id>` (default: `gpt-5.4-nano`).

## Session logs

Every local session is persisted under `~/.orca/sessions/<id>/`:

| File | Contents |
|------|----------|
| `session.log` | Human-readable timestamped log (errors, harness messages) |
| `events.jsonl` | Full harness event stream (one JSON object per line) |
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

## Future: `--remote`

`orca agent tui --remote` will use `createRemoteSession()` from `@orchestra/agent-client/remote` with the same TUI shell. See [agent-clients.md](agent-clients.md).

## Related docs

- [cli.md](cli.md) — full `orca` command surface
- [agent-harness.md](agent-harness.md) — harness loop under the client
- [agent-clients.md](agent-clients.md) — client API for TUI, Tauri, remote
