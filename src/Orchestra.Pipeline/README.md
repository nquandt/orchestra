# @orchestra/pipeline

Portable runner for [`.orchestra/pipeline.yaml`](../../spec/pipeline-contract.md) — same contract for agent sandboxes, GitHub Actions (`bunx`), and future Orchestra Pipelines.

**Repo owners:** setup best practices in [`spec/pipeline-contract.md`](../../spec/pipeline-contract.md).

**Status:** `0.1.0` — executes `.orchestra/pipeline.yaml` workflows locally, in CI, and from `orca pipeline run`.

## Commands

| Command | Purpose |
|---------|---------|
| `run [workflow]` | Execute a workflow (default: `validate`) |
| `validate` | Shorthand for `run validate` |
| `provision` | Install missing capabilities into the sandbox tools dir (dotnet, node, python) |
| `dry-run [workflow]` | Show planned steps without executing |
| `discover` | Show inferred toolchain markers |

**Provision and validate are separate.** `validate` / `run` never install toolchains — they only execute contract steps. In sandbox context they pick up tools already installed under `ORCHESTRA_SCRATCH_DIR/tools` via `PATH`.

```bash
# Worker sandboxes: bootstrap calls provision before validate automatically.
orca pipeline provision --context sandbox   # manual / local sandbox simulation
orca pipeline validate --context sandbox
orca pipeline run validate --context ci
orca pipeline dry-run validate --context sandbox
```

## Development

```bash
cd src/Orchestra.Pipeline
bun install
bun run typecheck
bun run src/cli.ts dry-run validate --context ci
```

## Publish to JSR

**Prerequisite:** [Public-ification cleanup](../../spec/TODO-public-ification.md) — JSR OIDC requires a **public** linked GitHub repo.

1. Link this GitHub repository to `@orchestra/pipeline` on [jsr.io](https://jsr.io/@orchestra/pipeline) (package settings → GitHub repository).
2. Bump `"version"` in `jsr.json` (and `package.json` to match).
3. Push tag `pipeline-v<version>` (e.g. `pipeline-v0.1.0`) — triggers [`.github/workflows/publish-jsr.yml`](../../.github/workflows/publish-jsr.yml).

Or publish locally (browser auth):

```bash
bunx jsr publish --dry-run
bunx jsr publish
```

## CI consumption (after publish)

Commit root [`.npmrc`](../../.npmrc) enables the JSR npm-compat scope:

```bash
bunx --bun @jsr/orchestra__pipeline@0.1.0 run validate --context ci
```
