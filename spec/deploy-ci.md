# Deploy from GitHub Actions

Orchestra deploys to Azure via [`deploy.sh`](../deploy.sh). CI reuses the same script by generating `deploy.local.env` from repository secrets (see [`.github/workflows/deploy-azure.yml`](../.github/workflows/deploy-azure.yml)).

**Workflows:**

| Workflow | Purpose |
|----------|---------|
| [Deploy (Azure)](../.github/workflows/deploy-azure.yml) | Push to `main` + manual dispatch |
| [CI (Pull Request)](../.github/workflows/ci-pr.yml) | Build/test + **required Bicep what-if** on `infra/**` changes |

Uses GitHub Environment **`production`** (optional — add required reviewers before prod deploys).

---

## 1. One-time setup (automated)

> ✅ Completed for the primary deployment on 2026-07-10. The steps below are kept for self-hosters / re-runs (the script is idempotent).

From a machine with `az login` and (optionally) `gh auth login`:

```bash
cp deploy.env.example deploy.local.env   # fill ORCHESTRA_* values
./scripts/setup-github-deploy.sh
```

The script is idempotent. It creates (or reuses) an Entra app `orchestra-github-actions`, federated credentials for `production`, `main`, pull requests, and JSR tags, RBAC on your resource group + ACR, repository secrets, and the **`production`** GitHub Environment (required by [deploy-azure.yml](../.github/workflows/deploy-azure.yml)).

### Manual Azure setup (alternative)

Create a dedicated App Registration for GitHub Actions (separate from the Orchestra API app registration).

#### A. App registration + federated credentials

1. **Entra ID → App registrations → New registration** — name: `orchestra-github-actions`
2. Note **Application (client) ID** → GitHub secret **`AZURE_CLIENT_ID`**
3. **Federated credentials** — issuer `https://token.actions.githubusercontent.com`, subjects:

| Name | Subject | Used by |
|------|---------|---------|
| `github-production` | `repo:YOUR_ORG/orchestra:environment:production` | Deploy workflow |
| `github-main` | `repo:YOUR_ORG/orchestra:ref:refs/heads/main` | Push deploys |
| `github-pull-request` | `repo:YOUR_ORG/orchestra:pull_request` | Bicep what-if on PRs |
| `github-jsr-tags` | `repo:YOUR_ORG/orchestra:ref:refs/tags/pipeline-v*` | JSR publish |

4. Note **Directory (tenant) ID** → **`AZURE_TENANT_ID`**

#### B. RBAC for the deploy identity

| Scope | Role | Why |
|-------|------|-----|
| Resource group | **Contributor** | Bicep deploy, Container Apps, ACR |
| Resource group | **User Access Administrator** | Role assignments in Bicep |
| ACR | **AcrPush** | Image push if Contributor alone fails |
| Sandbox group (data plane) | **Container Apps SandboxGroup Data Owner** | `aca sandboxgroup disk create` in `--worker` (403 without it). Assign once: `aca sandboxgroup role create --role "Container Apps SandboxGroup Data Owner" --principal-id <SP object id> --group <group>` — note this is a data-plane role on the sandbox group, so it must be re-granted if the group is recreated. |

Minimum for routine deploys: **Contributor** on RG + **AcrPush** on ACR + the sandbox data-plane role.

---

## 2. GitHub repository secrets

### Azure OIDC (required)

| Secret | Value |
|--------|-------|
| `AZURE_CLIENT_ID` | GitHub Actions app registration client ID |
| `AZURE_TENANT_ID` | Entra tenant ID |

### Orchestra deploy config (required)

Mirror [`deploy.env.example`](../deploy.env.example) / [`deploy.local.env`](../deploy.local.env):

| Secret | Maps to |
|--------|---------|
| `ORCHESTRA_AZURE_SUBSCRIPTION_ID` | Subscription ID |
| `ORCHESTRA_AZURE_RESOURCE_GROUP` | Resource group |
| `ORCHESTRA_ENTRA_APP_CLIENT_ID` | Orchestra API app registration |
| `ORCHESTRA_ENTRA_TENANT_ID` | Entra tenant |

### Optional

| Secret | Default |
|--------|---------|
| `ORCHESTRA_AZURE_LOCATION` | `centralus` |
| `ORCHESTRA_SANDBOX_GROUP` | `orchestra-sandbox-group` |
| `ORCHESTRA_FOUNDRY_RESOURCE` | `orchestra-project` |
| `ORCHESTRA_FOUNDRY_PROJECT` | same as resource |
| `ORCHESTRA_API_URL` | resolved from Container App FQDN |
| `ORCHESTRA_SANDBOX_WORKER_MI_CLIENT_ID` | from `--infra` output |

> `AZURE_CLIENT_ID` (GHA OIDC) and `ORCHESTRA_ENTRA_APP_CLIENT_ID` (Orchestra API) are usually **different** registrations.

---

## 3. CI behavior

### Pull request validate job

[`ci-pr.yml`](../.github/workflows/ci-pr.yml) runs `./scripts/validate.sh` on every PR (non-draft). That script prefers `./orca pipeline validate` from the repo root, which requires the Bun workspace packages (`@orchestra/pipeline`, CLI deps).

**Required order:**

1. `actions/setup-dotnet@v4` + `oven-sh/setup-bun@v2`
2. **`bun install --frozen-lockfile`** (repo root — resolves `./orca` workspace imports)
3. `./scripts/validate.sh`

`validate.sh` also self-heals locally when `@orchestra/pipeline` is missing (runs `bun install`), but CI must install explicitly — otherwise PR checks fail with `Cannot find module '@orchestra/pipeline'`.

See [sandbox-validation-architecture.md](sandbox-validation-architecture.md) for how CI validate differs from sandbox pre-push validate (context `ci` vs `sandbox`, future ACR shim in sandboxes only).

### Push to `main`

| Paths changed | Deploy target |
|---------------|---------------|
| `infra/**` | `./deploy.sh --infra` |
| `src/Orchestra.Worker/**` | `./deploy.sh --worker` |
| `src/**` (default) | `./deploy.sh --api --processor` |

### Manual workflow_dispatch

Targets: `api`, `processor`, `worker`, `api-processor`, `all-images`, `infra`, `entra`, **`full`** (no flags — complete bootstrap).

### PR: required Bicep what-if

When a PR modifies `infra/**`, the **`infra-what-if`** job in `ci-pr.yml` runs:

```bash
az deployment group what-if --resource-group ... --template-file infra/main.bicep ...
```

Add **`Bicep what-if`** as a required branch protection check before merging infra changes.

### GitHub Environment

[deploy-azure.yml](../.github/workflows/deploy-azure.yml) uses `environment: production`. Create it under **Settings → Environments** (the setup script creates it automatically). Add required reviewers there if you want approval gates before prod deploys.

### JSR publish (optional)

[publish-jsr.yml](../.github/workflows/publish-jsr.yml) uses OIDC — no `JSR_TOKEN` secret. Prerequisites:

1. Repository is **public** (JSR requirement)
2. Link the repo to `@orchestra/pipeline` on [jsr.io](https://jsr.io/@orchestra/pipeline) → Settings → GitHub repository
3. Federated credential `github-jsr-tags` (created by setup script)

### What CI does not run

| Target | Why |
|--------|-----|
| `--db-access` | Developer laptop SQL firewall only |
| `--entra` (bundled with `--api`) | Requires Microsoft Graph admin on the Orchestra app registration; GHA OIDC only has Azure RBAC. Run `./deploy.sh --entra` once locally after bootstrap. |
| Sandbox role assignments (`step_roles`) | Skipped in CI — the SP usually can't create data-plane role assignments. Assign the API/Processor MI roles once out-of-band; set `ORCHESTRA_MANAGE_SANDBOX_ROLES=true` to re-enable in CI, or `ORCHESTRA_SKIP_SANDBOX_ROLES=true` to skip everywhere. |

---

## 4. Local vs CI

| | Local | GitHub Actions |
|---|-------|----------------|
| Config | `deploy.local.env` | Generated by `.github/scripts/write-deploy-env.sh` |
| Auth | `az login` | OIDC `azure/login@v2` |
| Command | `./deploy.sh --api` | Same script, same flags |
| Entra (`ORCA_TOKEN`) | Runs with `--api` / full deploy | Skipped — run `./deploy.sh --entra` locally |

---

## Related

- [`deploy.sh`](../deploy.sh)
- [`infra/README.md`](../infra/README.md)
- [`spec/infra.md`](infra.md)
- [sandbox-validation-architecture.md](sandbox-validation-architecture.md)
