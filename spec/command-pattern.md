# Command Pattern Spec ( `/command (args)` )

## Status
**Implemented (phase 2)** — parser, hierarchical CLI registry, TUI slash registry. API/agent dispatch is future work.

## Problem
Orchestra currently has multiple ad-hoc ways to trigger work (CLI subcommands, API endpoints, agent tool calls). As the system grows, we need a consistent, discoverable, testable, and extensible way to:

- Parse and validate text commands in agent/tool/UI contexts using a single grammar.
- Route commands to strongly-typed handlers.
- Support future capabilities (auth checks, auditing, retries, idempotency).

The goal is to implement a **command pattern** where a command is represented as:

- **Name:** `command`
- **Args:** any remaining tokens parsed as a structured argument object

And the canonical textual form is:

- **`/command (args)`**

## Goals
1. Single command parsing + dispatch pipeline.
2. Handler interface that is uniform across CLI, agent tool calls, and API.
3. Central registry for command discovery and help.
4. Good error reporting (unknown command, invalid args, missing required args).
5. Provide a small example migration plan for adopting the command pattern.

## Non-Goals
- Full replacement of REST endpoints. Endpoints may remain the underlying transport; the command pattern defines a consistent *semantic layer*.
- Implementing all commands in one change.
- Designing a new query language; this is strictly `/<command> ...args`.

## Implementation (current)

| Component | Path | Role |
|-----------|------|------|
| Parser + tokenization | `src/Orchestra.Cli/src/lib/command-pattern.ts` | `parseCommandText`, `parseArgvIntoSchema` |
| Hierarchical CLI registry | `command-pattern.ts` → `CommandRegistry` | `/job list`, `/job status <id>` |
| CLI command handlers | `src/Orchestra.Cli/src/lib/orca-commands.ts` | Registers job commands; shared by bunli + `orca cmd` |
| TUI slash registry | `command-pattern.ts` → `SlashCommandRegistry` | `/model`, `/continue`, `/copy`, … |
| TUI handlers | `src/Orchestra.Cli/src/agent-tui/tui-commands.ts` | Registers TUI-only commands |

### Dual entry points (phase 2 complete for `job`)

- **bunli subcommands:** `orca job list` → `runOrcaCommand("job", "list", cfg)`
- **Slash text:** `orca cmd "/job list"` → `orcaCommands.dispatch(text, { cfg })`

Both paths call the same handler in `orca-commands.ts`.

### TUI slash commands

Flat registry (no subcommands): `/model`, `/continue`, `/reload`, …

Aliases inject argv before dispatch (`/copys` → `/copy --variant simplified`).

## Glossary
- **Command Text:** user/agent input like `/job list --status completed`
- **Command Name:** the identifier after `/`, e.g. `job` or `task`.
- **Args:** structured parameters derived from the remaining tokens.
- **Command Handler:** a registered unit that executes the command.
- **Command Context:** runtime metadata (user identity, correlation IDs, job/session IDs, etc.).

## Command Grammar

### Basic form
- `/<name> <args...>`

### Quoting and escaping
Use shell-like quoting rules (as close to POSIX as possible):
- Supports `"double quotes"` and `'single quotes'`.
- Backslash escaping for quotes inside the other quote type.

### Whitespace
- Leading/trailing whitespace is ignored.
- Multiple whitespace characters are treated as a single delimiter.

### Comments / blank lines
- Empty input => no-op (or return `NoCommand` depending on integration).
- Inputs not starting with `/` => `NotACommand`.

### Argument parsing
Preferred approach:
- Handlers declare an **argument schema**.
- The dispatcher parses tokens into that schema.

Implementation (chosen):
1. **Flag/option parser** (zod schemas + `parseArgvIntoSchema`):
   - `--flag value`
   - `--flag=value`
   - positional args when `positionalField` is declared

## Required Behavior

### 1) Parsing
- Given an input string, the parser returns one of:
  - `NotACommand`
  - `ParseError` (with error message + token index)
  - `ParsedCommand(name, tokens/args)`

### 2) Dispatching
- Dispatcher looks up `name` in a registry (flat for TUI, hierarchical for CLI groups).
- If not found => `UnknownCommand`.

### 3) Args validation
- If handler’s schema validation fails => return `InvalidArgs`.

### 4) Handler execution
- Handler receives typed context + args.

### 5) Output format
CLI handlers call existing `print()` / `error()` — formatting stays in the caller for now.

## Error Model
Standardize error codes:
- `NOT_A_COMMAND`
- `UNKNOWN_COMMAND`
- `PARSE_ERROR`
- `INVALID_ARGS`
- `PERMISSION_DENIED`
- `HANDLER_ERROR`

## Integration Points

### A) CLI ✅ (partial)
- bunli subcommands delegate to `CommandRegistry` for migrated commands.
- `orca cmd "/job list"` for slash-style invocation.

### B) Agent (future)
- Agent can propose `/command ...` strings.
- Tool loop can call dispatcher directly.

### C) API (future)
- Endpoint accepting command text server-side.

## Testing Requirements
- Unit tests: `command-pattern.test.ts`, `orca-commands.test.ts`, `tui-commands.test.ts`
- Parser: quotes, unknown command, invalid args
- Registry: hierarchical dispatch matches bunli handlers

## Example Migration Plan

### Phase 0 — Baseline ✅
- Identified `orca job list` as first candidate.

### Phase 1 — Add command layer ✅
- Parser + `CommandRegistry` + `SlashCommandRegistry`.

### Phase 2 — Dual-run ✅
- `orca job list` and `orca job status` call shared handlers.
- `orca cmd "/job list"` added.

### Phase 3 — Gradual replacement (in progress)
- Migrate remaining `orca job` / `orca task` subcommands.

### Phase 4 — Remove ad-hoc routing
- After stable migration, simplify duplicate routing in command files.

### Phase 5 — Expand to UI / Agent
- API endpoint + agent tool integration.

## Open Questions
- Should we support nested commands as `/job list` (hierarchical) or `/job.list` (dotted)? **Hierarchical (chosen).**
- What argument parsing library should we standardize on? **zod + `parseArgvIntoSchema`.**
- Should handlers return typed data only, leaving all formatting to the caller? **Yes for CLI v1.**
