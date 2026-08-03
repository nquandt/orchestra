# Deploying Orchestra to a fresh resource group

**What this is:** the runbook for standing up a complete, clean Orchestra environment in a new Azure
resource group, leaving the existing one untouched and running.

**Why this way.** The alternative — deploying onto the current environment — requires **dropping and
recreating the cloud database** first, because `001_baseline.sql` is a new script name and DbUp
journals by script name: it runs happily against the existing database, every
`IF OBJECT_ID(...) IS NULL` guard sees the old tables and skips them, migration reports success, and
then every request fails with `Invalid column name 'TenantId'` ([`HANDOFF.md`](HANDOFF.md) §4).

A fresh resource group sidesteps that entirely — a new database is empty, so the baseline applies as
intended — and it is **reversible**: the old environment keeps serving until you are satisfied, and
cleaning it up is a separate, unhurried decision. It also *is* the Azure gate the roadmap already
wanted (LQ-04).

> **What this does not prove.** A clean install exercises the clean-install path, not the *upgrade*
> path. Migrating a database that already has data remains the most important thing the local stack
> cannot test (**D-L6** in [`spec/openspecs/local-stack.md`](spec/openspecs/local-stack.md)), and this
> approach avoids that risk rather than retiring it. That is the right trade **now**, while all data
> is disposable test data. It will not be the right trade the first time real data exists, and the
> upgrade path will need proving before then.

---

## 0. Before you start

- `az`, `aca`, `docker`, `dotnet`, `bun` on PATH, and `az login` to the target subscription.
- Decide the new resource group name and region.
- Decide what is **reused** versus **recreated**. Not everything is resource-group scoped:

  | Thing | Scope | Recommendation |
  |---|---|---|
  | Entra app registration | Tenant | **Reuse.** Add the new API's redirect URI alongside the old one |
  | Azure AI Foundry resource | Its own RG, usually | **Reuse** unless you want full isolation; it is referenced by name via `ORCHESTRA_FOUNDRY_RESOURCE` |
  | SQL, Service Bus, Key Vault, ACR, Container Apps, sandbox group | The RG | **Recreate** — this is the point |
  | `job-token-signing-key` | New Key Vault | **New key**, created by `--job-token-key`. Correct for a new environment; never rotate it casually afterwards, because renewal requires a currently-valid token |

---

## 1. Stop CI from deploying to the *old* environment

**Do this first. It is the one step whose order actually matters.**

`.github/workflows/deploy-azure.yml` triggers on `push` to `main` for paths `src/**`, `infra/**`,
`deploy.sh` and the workflow itself. It reads the target from
`secrets.ORCHESTRA_AZURE_RESOURCE_GROUP`.

There are 36 unpushed commits. If you push them with that secret still pointing at the current
resource group, **CI will deploy this branch straight onto the old environment** — the exact outcome
this runbook exists to avoid, and the one that needs the database drop.

Pick one, before pushing anything:

- **Repoint CI** — update the `ORCHESTRA_AZURE_RESOURCE_GROUP` repository secret (and
  `ORCHESTRA_API_URL`, and anything else in §3 that changed) to the new environment. Then a push
  deploys where you want.
- **Or disable the workflow** while you deploy by hand, and repoint it afterwards.

Verify before pushing:

```bash
gh secret list                       # confirm what CI will target
gh workflow list                     # confirm deploy-azure.yml state
```

---

## 2. Create the resource group

`deploy.sh` runs `az deployment group create`, which requires the group to exist already — it does
not create it.

```bash
az group create -n <new-rg> -l <region>
```

---

## 3. Point local deploy config at it

```bash
cp deploy.env.example deploy.local.env    # gitignored
```

Set at least:

```bash
ORCHESTRA_AZURE_SUBSCRIPTION_ID=...
ORCHESTRA_AZURE_RESOURCE_GROUP=<new-rg>
ORCHESTRA_AZURE_LOCATION=<region>
ORCHESTRA_FOUNDRY_RESOURCE=...          # reused, or a new one
ORCHESTRA_FOUNDRY_PROJECT=...           # often the same string as the resource
ORCHESTRA_ENTRA_APP_CLIENT_ID=...       # reused
ORCHESTRA_ENTRA_TENANT_ID=...           # reused
```

Leave `ORCHESTRA_API_URL` unset for now — the new API has a new FQDN, and `--infra` will tell you
what it is.

---

## 4. Deploy

```bash
./deploy.sh                 # infra + worker + api + processor + entra
```

Or step by step, which is easier to read when something fails:

```bash
./deploy.sh --infra           # Bicep: SQL, Service Bus, Key Vault, ACR, Container Apps, sandbox group, RBAC
./deploy.sh --job-token-key   # create the agent job-token signing key (both apps fail fast without it)
./deploy.sh --worker          # worker image + sandbox disk
./deploy.sh --api             # API image (includes the SPA build) + entra
./deploy.sh --processor
```

Then:

- Note the API FQDN from the `--infra` output and set `ORCHESTRA_API_URL` in `deploy.local.env`.
- **Add that FQDN as a redirect URI on the Entra app registration**, alongside the existing one. Sign-in
  fails with an Entra error rather than an Orchestra one if you skip this, which is easy to misread.

---

## 5. Claim the tenant deliberately

**The first principal to authenticate against a freshly seeded tenant becomes the owner of its default
team** (ADR-18 decision 5). There is no platform administrator above that — ADR-16 decision 15 removed
the role — so a tenant whose default team has no owner is permanently unadministrable.

So the first authenticated request to the new environment is a decision, not a formality. Make it as
the operator, then confirm:

```bash
ORCA_API_URL=https://<new-api-fqdn> ./orca team members <teamId>
```

---

## 6. Prove it — the Azure gate

This is the part the local stack cannot do, and the reason a second environment was wanted at all.
Full table in [`handoffs/HANDOFF-local-stack.md`](handoffs/HANDOFF-local-stack.md) §5. In priority
order:

1. **Real identity end to end** — a genuine Entra token: signature, issuer, audience, lifetime, claim
   mapping, and `dedicated`-mode tenant pinning. Locally this is a Development-only header seam, so
   none of it has ever run.
2. **Cross-tenant isolation at the endpoint layer** — two tenants, and a cross-tenant read returning
   **404**. Locally every principal lands in the seed tenant, so this is covered only at the data
   layer by `PermissionRuleTests`.

   These two are the ones not to deploy without.
3. **ACA sandbox isolation** and lifecycle — locally sandboxes are plain containers.
4. **Managed identity and Key Vault**, including job-token key rotation.
5. **Git credentials** — real PATs and the per-URL credential helper; the local fixture is
   unauthenticated `git://`.
6. **A real Foundry model** driving an agent turn to a terminal status.
7. **The Processor's DI graph** — `Host.CreateApplicationBuilder` does not enable `ValidateScopes`, so
   a captive-dependency bug that would throw in the API stays silent there.

Then walk [`TESTING-LOCALLY.md`](TESTING-LOCALLY.md) §4 against the deployed portal with two real
Entra identities. It is written for the local stack, but every access-control expectation in it is
environment-independent, and it is the only check that covers the affordances end to end.

Confirm `Orchestra:LocalDev:AuthEnabled` is **unset** in the new environment (debt D-6). It must never
be reachable in a deployment; `LocalDevAuthGate` also requires `Development`, so this is belt and
braces.

---

## 7. Configured nowhere, and therefore inert

Carried over from [`HANDOFF.md`](HANDOFF.md) §4 — none of these are bugs, but all are worth knowing
before you conclude the new environment "works":

- `Orchestra:Tenancy:CentralConfigRepoUrl` — unset means no team- or tenant-scope agent declaration is
  honoured.
- `Orchestra:Governance:EstimatedJobCostUsd` — defaults to $0.50, deliberately conservative and
  explicitly unvalidated.
- **`SpendLimits` rows — none seeded, so no budget cap is enforced anywhere.** The enforcement path is
  live and tested; it simply has nothing to enforce. A product call, not an engineering one, and worth
  making before an autonomous agent runs unattended against a real model.

---

## 8. Retiring the old environment

Not part of this runbook, and deliberately not automated. Keep the old resource group until the new
one has been exercised properly — at minimum §6's first two items and a two-identity walkthrough.

When you do retire it, remember the Entra app registration is shared: remove only the old redirect
URI, not the registration.
