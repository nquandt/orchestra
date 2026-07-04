# Deploy from GitHub Actions

Orchestra deploys to Azure via [`deploy.sh`](../deploy.sh). CI reuses the same script by generating `deploy.local.env` from repository secrets (see [`.github/workflows/deploy-azure.yml`](../.github/workflows/deploy-azure.yml)).

**Workflow:** [Deploy (Azure)](../.github/workflows/deploy-azure.yml)

| Trigger | Behavior |
|---------|----------|
| Push to `main` (paths: `src/**`, `infra/**`, `deploy.sh`) | `./deploy.sh --api --processor` |
| Manual **workflow_dispatch** | Choose target: `api`, `processor`, `worker`, `api-processor`, `all-images`, `infra`, `entra` |

Uses GitHub Environment **`production`** (optional but recommended — add required reviewers before prod deploys).

---

## 1. One-time Azure setup (OIDC)

Create a dedicated App Registration for GitHub Actions (separate from the Orchestra API app registration).

### A. App registration + federated credential

1. **Entra ID → App registrations → New registration**
   - Name: `orchestra-github-actions`
   - No redirect URI needed

2. Note **Application (client) ID** → this becomes GitHub secret **`AZURE_CLIENT_ID`**

3. **Certificates & secrets → Federated credentials → Add**
   - Issuer: `https://token.actions.githubusercontent.com`
   - Subject identifier (adjust org/repo/branch as needed):

   ```
   repo:YOUR_ORG/orchestra:ref:refs/heads/main
   ```

   For manual-only deploys (no push trigger):

   ```
   repo:YOUR_ORG/orchestra:environment:production
   ```

4. Note **Directory (tenant) ID** → GitHub secret **`AZURE_TENANT_ID`**

### B. RBAC for the deploy identity

Assign roles to the app registration's service principal (create SP on first use if needed):

| Scope | Role | Why |
|-------|------|-----|
| Resource group (your `ORCHESTRA_AZURE_RESOURCE_GROUP`) | **Contributor** | Container Apps, deployments, ACR push via `az acr login` |
| Resource group | **User Access Administrator** (or custom) | `step_infra` / sandbox group role assignments |
| ACR (if push fails) | **AcrPush** | Explicit push to `*.azurecr.io` |
| Subscription (only if `--entra`) | **Application Administrator** or Graph app perms | `deploy.sh --entra` patches Entra app registration |

Minimum for routine **`--api --processor --worker`** deploys: **Contributor** on the resource group + **AcrPush** on ACR.

### C. Verify locally with the same SP (optional)

```bash
az login --service-principal \
  -u "$AZURE_CLIENT_ID" \
  -p "$FEDERATED_NOT_APPLICABLE" \
  --tenant "$AZURE_TENANT_ID"
# OIDC is GHA-only; use az login interactively to test deploy.sh instead
```

---

## 2. GitHub repository secrets

Settings → Secrets and variables → Actions → **Repository secrets** (or Environment secrets under `production`).

### Azure OIDC (required)

| Secret | Value (your deployment) |
|--------|-------------------------|
| `AZURE_CLIENT_ID` | App registration client ID for **github-actions** SP (not necessarily the Orchestra API app) |
| `AZURE_TENANT_ID` | Entra tenant ID (same as `ORCHESTRA_ENTRA_TENANT_ID` for most setups) |

### Orchestra deploy config (required)

These mirror [`deploy.local.env`](../deploy.local.env) / [`deploy.env.example`](../deploy.env.example). Copy values from your local `deploy.local.env` (gitignored):

| Secret | Maps to |
|--------|---------|
| `ORCHESTRA_AZURE_SUBSCRIPTION_ID` | `ORCHESTRA_AZURE_SUBSCRIPTION_ID` |
| `ORCHESTRA_AZURE_RESOURCE_GROUP` | `ORCHESTRA_AZURE_RESOURCE_GROUP` |
| `ORCHESTRA_AZD_ENV` | `ORCHESTRA_AZD_ENV` |
| `ORCHESTRA_ENTRA_APP_CLIENT_ID` | `ORCHESTRA_ENTRA_APP_CLIENT_ID` |
| `ORCHESTRA_ENTRA_TENANT_ID` | `ORCHESTRA_ENTRA_TENANT_ID` |

### Orchestra deploy config (optional — have defaults in script)

| Secret | Maps to | Default if omitted |
|--------|---------|-------------------|
| `ORCHESTRA_AZURE_LOCATION` | `ORCHESTRA_AZURE_LOCATION` | `centralus` |
| `ORCHESTRA_SANDBOX_GROUP` | `ORCHESTRA_SANDBOX_GROUP` | `orchestra-sandbox-group` |
| `ORCHESTRA_FOUNDRY_RESOURCE` | `ORCHESTRA_FOUNDRY_RESOURCE` | `orchestra-project` |
| `ORCHESTRA_FOUNDRY_PROJECT` | `ORCHESTRA_FOUNDRY_PROJECT` | same as resource |
| `ORCHESTRA_API_URL` | `ORCHESTRA_API_URL` | resolved from `az containerapp show` |
| `ORCHESTRA_SANDBOX_WORKER_MI_CLIENT_ID` | `ORCHESTRA_SANDBOX_WORKER_MI_CLIENT_ID` | omitted |

> **Note:** `AZURE_CLIENT_ID` (GHA OIDC) and `ORCHESTRA_ENTRA_APP_CLIENT_ID` (Orchestra API) are often **different** app registrations. You can reuse the same SP if you grant it Graph permissions for `--entra`, but a dedicated deploy SP is cleaner.

---

## 3. First deploy from Actions

1. Add all secrets above
2. Create GitHub Environment **`production`** (Settings → Environments) if you want approval gates
3. **Actions → Deploy (Azure) → Run workflow**
   - Start with **`api-processor`** to match local `./deploy.sh --api --processor`
4. Watch logs — first run may take 15–30 min (Docker builds, ACR push)

### What CI does *not* run by default

| Target | When to use |
|--------|-------------|
| `--app` (`azd up`) | **Local only** for now — requires `.azure/` azd env state not in git |
| `--infra` | Bicep / sandbox group changes — manual workflow, review plan first |
| `--entra` | Entra app registration patches — rare; needs Graph permissions |
| `--db-access` | Developer laptop SQL firewall — never in CI |

---

## 4. Local vs CI

| | Local | GitHub Actions |
|---|-------|----------------|
| Config file | `deploy.local.env` (gitignored) | Generated by `.github/scripts/write-deploy-env.sh` |
| Azure auth | `az login` | OIDC via `azure/login@v2` |
| Command | `./deploy.sh --api` | Same script, same flags |

Your `deploy.local.env` is already populated with production values for local `./deploy.sh` runs.

---

## 5. Troubleshooting

| Symptom | Fix |
|---------|-----|
| `AADSTS70021` / federated login failed | Check federated credential **subject** matches repo + branch/environment |
| `AuthorizationFailed` on `az containerapp update` | Grant **Contributor** on RG to GHA SP |
| `denied: requested access to the resource is denied` on docker push | Grant **AcrPush** on ACR |
| `azd env select` fails in `--app` | Run `azd up` locally once; don't use `--app` from CI until azd remote state is configured |
| `aca: command not found` | Workflow installs to `$HOME/.local/bin` — check PATH step |
| API URL not resolved | Set secret `ORCHESTRA_API_URL` |

---

## Related

- [`deploy.sh`](../deploy.sh) — deploy flags and steps
- [`deploy.env.example`](../deploy.env.example) — variable reference
- [`spec/infra.md`](infra.md) — cloud topology
