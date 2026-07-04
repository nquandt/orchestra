# HANDOFF — Pipeline contract & public-ification

**Last updated:** 2026-07-03  
**Branch:** `main` (uncommitted work — see [What landed locally](#what-landed-locally))

---

## Summary

Spike **S-07** (agent pre-push validation) evolved into a **platform strategy**: one repo-owned pipeline contract (`.orchestra/pipeline.yaml`) executed by agents, CI (`bunx`), and future Orchestra Pipelines. **`@orchestra/pipeline`** is claimed on JSR; scaffold package and publish workflow exist. **JSR publish is blocked** until the GitHub repo is public and internal infra references are scrubbed.

---

## What landed locally

| Area | Status | Location |
|------|--------|----------|
| Strategy spec | ✅ Done | `spec/spikes/s07-agent-pre-push-validation.md` |
| Public-ification checklist | ✅ Done | `spec/TODO-public-ification.md` |
| Pipeline package (scaffold) | ✅ `0.1.0` stub | `src/Orchestra.Pipeline/` |
| `orca pipeline` CLI | ✅ Wired | `src/Orchestra.Cli/src/commands/pipeline.ts` |
| Dogfood contract | ✅ Done | `.orchestra/pipeline.yaml` (`validate` workflow) |
| Validate entry script | ✅ Done | `scripts/validate.sh` (orca → bunx fallback) |
| JSR publish workflow | ✅ Ready | `.github/workflows/publish-jsr.yml` (tag `pipeline-v*`) |
| JSR npm-compat | ✅ Done | root `.npmrc` (`@jsr:registry=…`) |
| LICENSE (MIT) | ✅ Done | root + `src/Orchestra.Pipeline/LICENSE` |
| Env template | ✅ Done | `.env.example` |
| **Runner implementation** | 🔴 Stub | `run` exits 2; `dry-run` works |
| **JSR publish** | 🔴 Blocked | Private repo + public-ification |
| **CI alignment** | 🔴 Not yet | `ci-pr.yml` still inline steps |
| **Worker pre-push gate** | 🔴 Not yet | Phase 2 |

Verify locally:

```bash
bun install
./orca pipeline dry-run validate --context ci
cd src/Orchestra.Pipeline && npx jsr publish --dry-run --allow-dirty
```

---

## Architecture (decided)

```
.orchestra/pipeline.yaml          ← teams define workflows once
        │
        ├── Agent sandbox (L1)    orca pipeline run / worker pre-push
        ├── GitHub Actions (L2)   bunx @jsr/orchestra__pipeline run validate --context ci
        └── Orchestra Pipelines   same library, native executor (future)
```

- **Contexts** (`sandbox` vs `ci`) express capability differences (Docker, env), not duplicate step lists.
- **`@orchestra/pipeline`** on JSR — publish via OIDC after public repo linked.
- Lazy capability install in sandbox (Phase 2); GHA keeps `setup-bun` / `setup-dotnet` for now.

Full design: `spec/spikes/s07-agent-pre-push-validation.md`

---

## Next agent: public-ification (priority)

**Goal:** Make this repo safe to set **public** on GitHub so JSR OIDC publish works.

**Primary doc:** [`spec/TODO-public-ification.md`](spec/TODO-public-ification.md)

### Start here

1. Read `spec/TODO-public-ification.md` end-to-end.
2. **Decide strategy** (Phase D): full monorepo public vs split `@orchestra/pipeline` into its own public repo.
3. Run audit:
   ```bash
   rg -i '32eb45e9|rg-orchestra|whitesand|alwayson|nquandt/orchestra' --glob '!bun.lock' --glob '!node_modules'
   ```
4. Replace hardcoded Azure subscription, resource group, live API URLs, Foundry resource IDs with placeholders or gitignored local config (`deploy.local.env` pattern).
5. Scrub **AGENTS.md**, **HANDOFF.md** (this file), **spec/infra.md**, **spec/cli.md**, **AppHost.cs**, **deploy.sh**, **orca** launcher default `ORCA_API_URL`.
6. Redact **tests** using `github.com/nquandt/orchestra` → generic example org.
7. When clean: flip repo to **public**, link JSR package → GitHub repo, tag `pipeline-v0.1.0`, run publish workflow.

### Already done for public prep

- [x] MIT `LICENSE`
- [x] `.env.example` (no secrets)
- [x] JSR package isolated (no `@orchestra/agent` dependency in publish set)

### Do not publish `@orchestra/pipeline@0.1.0` until

- Repo is public and linked on JSR
- Public-ification Phase A checklist is complete
- (Recommended) Phase 1 runner at least executes yaml `run` steps — otherwise publish is an empty stub

---

## After public-ification: Phase 1 (pipeline runner)

**Owner:** Platform / infra agent after repo is public.

1. **Implement `@orchestra/pipeline` runner** (`src/Orchestra.Pipeline/src/`):
   - Load + validate `.orchestra/pipeline.yaml`
   - Resolve `context: auto`, path triggers, step DAG
   - Execute `steps[].run` (shell), stream output
   - Honor `ORCHESTRA_SKIP_DOCKER` for test skips (coordinate with Shared.Tests traits)
2. **Point CI at contract:**
   - Update `.github/workflows/ci-pr.yml` → `./scripts/validate.sh` or pinned `bunx @jsr/orchestra__pipeline@…`
3. **Publish JSR** `0.1.0` (or bump to `0.1.1` if stub was published by mistake)
4. **AGENTS.md** — agents run `./scripts/validate.sh` before finishing code turns

---

## Phase 2 — Worker pre-push gate

1. `SandboxExecutor` in worker using `@orchestra/pipeline` workspace package
2. Hook **`gracefulShutdown`** before `pushBranchIfChanged` (`src/Orchestra.Worker/src/worker.ts`)
3. Emit `pipeline.*` events
4. Lazy SDK install from contract `capabilities`
5. `ORCHESTRA_SKIP_VALIDATION=1` escape hatch

---

## Phase 3+

- Project DB settings (`ValidationRequired`, `PrePushMode`)
- `orca pipeline lint` — CI must delegate to runner, not inline commands
- L3 post-push CI watch (optional)
- Orchestra Pipelines product (new executor, same yaml)

---

## Key files

| File | Purpose |
|------|---------|
| `spec/spikes/s07-agent-pre-push-validation.md` | Full strategy + schema |
| `spec/TODO-public-ification.md` | Public repo checklist |
| `.orchestra/pipeline.yaml` | Dogfood `validate` workflow |
| `scripts/validate.sh` | Unified entry for agent / CI / local |
| `src/Orchestra.Pipeline/` | JSR package source |
| `.github/workflows/publish-jsr.yml` | OIDC publish on `pipeline-v*` tag |
| `.github/workflows/ci-pr.yml` | Still legacy inline build (change in Phase 1) |

---

## JSR publish checklist (when unblocked)

1. [ ] GitHub repo **public**
2. [ ] JSR [@orchestra/pipeline](https://jsr.io/@orchestra/pipeline) → Settings → link this repository
3. [ ] Bump version in `jsr.json` + `package.json` if needed
4. [ ] Commit, tag: `git tag pipeline-v0.1.0 && git push origin pipeline-v0.1.0`
5. [ ] Confirm workflow **Publish JSR (@orchestra/pipeline)** succeeds
6. [ ] CI: `bunx --bun @jsr/orchestra__pipeline@0.1.0 run validate --context ci`

---

## Context for agents

- **Do not** modify deployed SQL migrations (see AGENTS.md DbUp rules).
- **Do not** run ad-hoc cloud deploys — use `./deploy.sh` flags when deploy is needed.
- **Do not** publish to JSR from a private/unlinked repo expecting OIDC to work.
- Spike status: strategy agreed; implementation is Phase 0 scaffold + public gate.

---

**Next agent:** Start with [`spec/TODO-public-ification.md`](spec/TODO-public-ification.md). Do not implement Phase 1 runner until public-ification strategy is decided and Phase A scrub is underway or complete.
