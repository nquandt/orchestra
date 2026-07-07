# TODO: Public-ification cleanup

**Goal:** Make this repository (and `@orchestra/pipeline` on JSR) safe to publish publicly so we can link GitHub → JSR OIDC and ship the pipeline runner.

**Status:** 🟡 Ready for review — tree scrubbed; flip repo public + git history audit remain  
**Owner:** TBD  
**Related:** [s07-agent-pre-push-validation.md](spikes/s07-agent-pre-push-validation.md), [src/Orchestra.Pipeline/README.md](../src/Orchestra.Pipeline/README.md)

---

## Why this is required

- JSR **GitHub Actions OIDC publish** requires linking a **public** GitHub repository to `@orchestra/pipeline`.
- Even if only `src/Orchestra.Pipeline/` is published to JSR, the linked repo is visible — scrub the whole tree.
- `@orchestra/pipeline` is MIT-licensed in `jsr.json`; the monorepo should match before first publish.

---

## Phase A — Gate (must complete before public repo + first JSR publish)

### Repository & registry

- [ ] **Make GitHub repository public** (or split: public `orchestra` repo for pipeline + docs, private deploy monorepo — decide strategy first)
- [ ] **Link public repo** to `@orchestra/pipeline` on [jsr.io](https://jsr.io/@orchestra/pipeline) (Settings → GitHub repository)
- [x] Add root **`LICENSE`** (MIT, to match `jsr.json`); copy in `src/Orchestra.Pipeline/LICENSE` for JSR publish
- [x] Add **`.env.example`** at repo root (placeholders only)
- [ ] Confirm **`@orchestra` JSR scope** ownership / org policy for public packages

### Secrets & credentials (zero tolerance)

- [x] Audit git history for committed secrets (`.env`, PATs, API keys) — rotate anything found. **Done 2026-07-07:** no rotatable secrets in history or tree. Infra identifiers remain in history (subscription ID, `rg-orchestra-v2` resource names, SP/MI principal IDs — commit `4d20ed8` `infra/baseline/` + `DELETE/`); these are not credentials and are acceptable for a public repo, or rewrite history before flipping public if you want them gone. `DELETE/` removed from the tree 2026-07-07.
- [x] Verify `.gitignore` covers `.env`, `deploy.local.env`, `*.pem`, local credential files
- [x] Remove or redact **Foundry resource names / API key paths** from docs where not needed for self-hosters
- [x] Ensure `deploy.sh`, AppHost, and docs use **placeholders** or env vars — not hardcoded subscription IDs as the only path

### Hardcoded Azure / personal infra

- [x] [AGENTS.md](../AGENTS.md) — live URLs, subscription ID, Foundry resource IDs removed
- [x] [deploy.sh](../deploy.sh) — reads `deploy.local.env`; no hardcoded subscription / API URL fallbacks
- [x] [AppHost.cs](../src/Orchestra.AppHost/AppHost.cs) — `ORCHESTRA_*` env vars
- [x] [orca](../orca) / [Orchestra.Cli/README.md](../src/Orchestra.Cli/README.md) — default `ORCA_API_URL` → localhost
- [x] [spec/infra.md](infra.md), [spec/cli.md](cli.md), [spec/decisions.md](decisions.md), [spec/security.md](security.md) — redacted
- [x] [PrIdentityTests.cs](../tests/Orchestra.Shared.Tests/PrIdentityTests.cs) — generic example org/repo
- [x] Add **`deploy.env.example`** + gitignored **`deploy.local.env`** pattern

---

## Phase B — `@orchestra/pipeline` package (JSR publish surface)

The published tarball is only `src/Orchestra.Pipeline/**` (see `jsr.json` `publish.include`). Still review:

- [x] **No imports** from `@orchestra/agent`, worker, or API code
- [x] **No hardcoded** Orchestra cloud URLs in runner / CLI
- [x] README is **self-contained** for external consumers
- [ ] `0.1.0` stub → implement Phase 1 runner **before** marketing the package; or publish `0.0.x` as explicit pre-release
- [ ] Run `npx jsr publish --dry-run` on clean tree before tagging
- [ ] Tag + [publish-jsr.yml](../.github/workflows/publish-jsr.yml): `pipeline-v0.1.0`

---

## Phase C — Monorepo docs & agent context (public repo hygiene)

- [x] **AGENTS.md** — stripped deploy subscription, live URLs, personal Foundry IDs
- [x] **HANDOFF.md**, **LOCAL_AUTH.md** — reviewed and deleted with `DELETE/` (2026-07-07; recoverable from git history)
- [x] **spec/decisions.md** — subscription IDs redacted
- [x] **spec/spikes/** — personal subscription / RG names redacted in s02, s05
- [x] Internal scratch file moved to `DELETE/`

---

## Phase D — Optional split (if full monorepo cannot go public)

If the platform must stay private but `@orchestra/pipeline` must be public:

- [ ] Extract `Orchestra.Pipeline` to **`orchestra/pipeline`** (or `orchestra/orchestra`) public repo
- [ ] Submodule or JSR-only consumption from private monorepo
- [ ] CI in public repo: JSR publish only; private repo pins `@jsr/orchestra__pipeline@version`

Document chosen strategy here once decided:

```
Strategy: [x] Full monorepo public (recommended — prep complete)   [ ] Split pipeline repo   [ ] Other: ___
```

---

## Phase E — After public flip

- [ ] First JSR publish: `@orchestra/pipeline@0.1.0` via tag `pipeline-v0.1.0`
- [x] Root [`.npmrc`](../.npmrc) committed — verify CI can `bunx @jsr/orchestra__pipeline`
- [ ] Update [ci-pr.yml](../.github/workflows/ci-pr.yml) to use published runner (when Phase 1 lands)
- [ ] Security pass: Dependabot / secret scanning enabled on public repo
- [x] README at repo root: what Orchestra is, self-hosted vs packages, link to JSR

---

## Before you flip public

1. **Review [`DELETE/`](../DELETE/)** — internal docs staged for removal; copy anything you need privately, then delete the folder.
2. **Create `deploy.local.env`** from `deploy.env.example` (use values from old HANDOFF/LOCAL_AUTH if needed — those files are in `DELETE/`).
3. **Run audit** (should return no hits outside `DELETE/` and this doc's examples):

```bash
rg -i '32eb45e9|rg-orchestra|whitesand|alwayson|nquandt/orchestra' \
  --glob '!bun.lock' --glob '!node_modules' --glob '!DELETE/**'
```

4. **Git history audit** — `git log -p --all -S '32eb45e9'` etc.; rotate any leaked secrets; consider `git filter-repo` if history contains credentials.

```bash
cd src/Orchestra.Pipeline && npx jsr publish --dry-run
```

---

## Not in scope (explicitly private forever)

- Azure subscription credentials, Key Vault values, Service Bus connection strings
- Production SQL connection strings, Entra tenant-specific client IDs (configure via `deploy.local.env`)
- Customer repo URLs, job IDs, sandbox names from production
