# @orchestra/pipeline

Portable runner for [`.orchestra/pipeline.yaml`](../../spec/spikes/s07-agent-pre-push-validation.md) — same contract for agent sandboxes, GitHub Actions (`bunx`), and future Orchestra Pipelines.

**Status:** Scaffold (`0.1.0`). `run` exits with code 2 until Phase 1 implements step execution. `dry-run` resolves workflow/context and succeeds.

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
