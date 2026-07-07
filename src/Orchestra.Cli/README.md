# Orchestra CLI (`orca`)

Agent-facing command interface for task management, jobs, git, and platform
dogfooding. Written in TypeScript with [bunli](https://bunli.dev) and run by Bun.

## Requirements

- [Bun](https://bun.sh) (the worker image is Bun-based; install locally for dev)
- Auth: `ORCA_API_URL` set (defaults to `http://localhost:5013` via `./orca`), plus either `az login` (local) or `ORCA_TOKEN` (sandboxes).
  See [`spec/security.md`](../../spec/security.md) and [`deploy.env.example`](../../deploy.env.example).

```bash
bun install                 # once, from this directory
export ORCA_API_URL=http://localhost:5013   # optional — ./orca sets this by default
```

## Run (development)

Run straight from source — no build step:

```bash
bun run src/index.ts task list
bun run src/index.ts --help
# or via the script:
bun run dev task list
```

## Build (standalone binary)

One-liner — compiles a standalone native executable into `dist/`:

```bash
bun run build        # → bunli build → dist/index.exe (native)
./dist/index.exe task list
```

`bunli build` (config in `bunli.config.ts`) bundles the CLI and the Bun runtime
into a single executable. Only `@bunli/core` + `zod` are runtime dependencies;
`bunli` itself is a dev dependency (build tooling).

## Repo-root launcher (recommended for local use)

The repo root ships thin `orca` launchers that run this CLI from source under Bun
(no build, always current). From the **repo root**:

```bash
./orca task list      # bash / git-bash
.\orca task list      # PowerShell / cmd (resolves orca.cmd)
```

They exec `bun run src/Orchestra.Cli/src/index.ts "$@"` and default `ORCA_API_URL`
to the Azure Container App (export your own to override). They also set
`ORCA_CLI_SELF` (`./orca` or `.\orca.cmd`) so harness prompts tell agents to
re-invoke the same launcher — no global install required for dogfooding. Run
`bun install` in this directory once first; auth still comes from `az login`
(or `ORCA_TOKEN`).

## Other ways to install

```bash
# alias the source run from anywhere
alias orca='bun run /path/to/src/Orchestra.Cli/src/index.ts'

# build once, then symlink the binary
bun run build && ln -sf "$PWD/dist/index.exe" /usr/local/bin/orca
```

In the **worker image** none of this is needed: the Dockerfile drops a wrapper at
`/usr/local/bin/orca` that runs `bun /opt/orchestra/cli/src/index.ts "$@"`.

## Common commands

```bash
orca whoami                                   # identity + context
orca task list                                # list tasks (JSON when piped, table in a TTY)
orca task create --title "Fix bug" --role engineer --mode auto-continue
orca task update <id> --status ready          # reopen / move task (PATCH /api/tasks/{id})
orca task note --summary "findings..."        # notes only (no status change)
orca task complete --summary "Done"           # close task, unlock dependents
orca job list
orca job inspect <id>                          # why auto-PR did or did not run
orca git push --message "..." && orca git pr --title "..."
```

Run `orca --help` or `orca <group> --help` for the full surface.

## Notes for contributors

- Multi-word flags use **hyphenated option keys** (`"task-id"`, `"depends-on"`,
  `"api-url"`) — bunli maps the option key verbatim to the flag name.
- Output goes through `lib/output.ts` `print()` (console, TTY-aware), **not**
  bunli's `output()`. `output()`/`render` pull in bunli's OpenTUI/React runtime,
  which is unnecessary for a headless CLI and won't resolve under a bare `bun run`.
- Shared `--api-url`/`--token` options and `resolveConfig()` live in `lib/options.ts`.
- Typecheck with `bun run typecheck`.
