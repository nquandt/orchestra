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
  | Azure AI Foundry resource | **The RG — see below** | **Recreate.** Cross-group reuse is not possible as the Bicep stands |
  | SQL, Service Bus, Key Vault, ACR, Container Apps, sandbox group | The RG | **Recreate** — this is the point |
  | `job-token-signing-key` | New Key Vault | **New key**, created by `--job-token-key`. Correct for a new environment; never rotate it casually afterwards, because renewal requires a currently-valid token |

### Foundry cannot be reused across resource groups

`infra/worker-roles/worker-roles.module.bicep` declares the account as `existing` with **no `scope:`**,
so it always resolves inside the *deployment's own* resource group:

```bicep
resource foundryAccount 'Microsoft.CognitiveServices/accounts@2024-10-01' existing = {
  name: foundryAccountName          // resolved in resourceGroup(), not cross-group
}
```

Point `ORCHESTRA_FOUNDRY_RESOURCE` at an account in another group and `--infra` fails in the
`worker-roles` module with a not-found. **Create a new Foundry account in the new group.**

Two consequences that are easy to miss:

- **The name is a globally-unique DNS subdomain, not a label.** `AiSummaryGenerator.cs` builds
  `https://{ResourceId}.cognitiveservices.azure.com/…` and `Orchestra.Agent/src/provider/foundry.ts`
  builds `https://{resourceId}.services.ai.azure.com/api/projects/{projectId}`. So the new account
  **cannot** take the old one's name while the old one exists, and `ORCHESTRA_FOUNDRY_RESOURCE` /
  `_PROJECT` therefore **do** change — §6's "only if you created a new Foundry" always applies.
- **Creating a project needs `allowProjectManagement`.** A fresh `AIServices` account rejects the child
  project with *"Project can only created under AIServices Kind account with allowProjectManagement set
  to true"*. Patch the account first, then create the project:

  ```bash
  az cognitiveservices account create -n <new-foundry> -g <new-rg> -l <region> \
    --kind AIServices --sku S0 --custom-domain <new-foundry> --assign-identity --yes
  az resource patch --id ".../accounts/<new-foundry>" --api-version 2025-04-01-preview \
    --properties '{"allowProjectManagement":true}'
  az resource create --id ".../accounts/<new-foundry>/projects/<new-foundry>" \
    --api-version 2025-04-01-preview --is-full-object \
    --properties '{"location":"<region>","identity":{"type":"SystemAssigned"},"properties":{}}'
  ```

- **Model quota is subscription-wide, not per-region.** Every region reports the *same*
  `OpenAI.GlobalStandard.<model>` used/limit. If the old environment already holds all of it, the new
  Foundry cannot get a deployment until capacity is freed — moving region does not help. Check before
  you start:

  ```bash
  az cognitiveservices usage list -l <region> \
    --query "[?name.value=='OpenAI.GlobalStandard.gpt-5.4-nano'].{used:currentValue,limit:limit}" -o table
  ```

  The default model is `OrchestraDefaults.Model` (`gpt-5.4-nano`). Freeing capacity means shrinking or
  deleting a deployment somewhere — a decision for whoever owns the environment, not a step to
  improvise. Note that a **soft-deleted account keeps holding its quota until purged**
  (`az cognitiveservices account purge`).

---

## 1. Keep CI away from the old environment while you work

`.github/workflows/deploy-azure.yml` triggers on `push` to `main` for `src/**`, `infra/**`,
`deploy.sh` and the workflow itself, and reads its target from
`secrets.ORCHESTRA_AZURE_RESOURCE_GROUP`. Push the unpushed commits with that secret unchanged and
**CI deploys this branch onto the old environment** — the outcome this runbook exists to avoid.

You are deploying the first round by hand, so the only rule is: **do not push until §6.** For belt and
braces, disable the workflow while you work:

```bash
gh workflow disable deploy-azure.yml
```

All the `ORCHESTRA_*` and `AZURE_*` secrets are **repository**-level (the `production` environment has
none of its own and no protection rules), so there is one place to change them, in §6.

---

## 2. Create the resource group, and give CI access to it

`deploy.sh` runs `az deployment group create`, which needs the group to exist — it does not create it.

```bash
az group create -n <new-rg> -l <region>
```

**Then grant the CI service principal Contributor *and* User Access Administrator on the new group.**
This is the step most easily missed: the principal behind `AZURE_CLIENT_ID` has rights on the *old*
resource group, and nothing about creating a new one carries them over. Without it CI's first run
fails after login.

> **Contributor is enough as of 2026-08, but only just.** Originally it was not: `manageRbacAssignments`
> gated only `worker_roles` and `orchestra_rbac`, while the **AcrPull** assignment in
> `infra/resources.bicep` and the `keyvault`/`messaging`/`storage` role modules were **ungated**. Every
> deploy therefore attempted `Microsoft.Authorization/roleAssignments/write`, and CI died with:
>
> ```
> InvalidTemplateDeployment: Authorization failed for template resource … of type
> 'Microsoft.Authorization/roleAssignments' … does not have permission to perform action
> 'Microsoft.Authorization/roleAssignments/write'
> ```
>
> The old resource group grants its CI principal User Access Administrator as well, which is why this
> never surfaced there. Those assignments are now gated on the same flag, so CI needs Contributor
> only. **If you add a new role assignment to the templates, gate it** — otherwise you silently
> reintroduce the requirement for a privileged CI principal.

```bash
# The object id of the SP behind the AZURE_CLIENT_ID secret
CI_SP=$(az ad sp show --id <AZURE_CLIENT_ID> --query id -o tsv)

az role assignment create \
  --assignee-object-id "$CI_SP" \
  --assignee-principal-type ServicePrincipal \
  --role Contributor \
  --scope "/subscriptions/<sub-id>/resourceGroups/<new-rg>"
```

**CI also needs the sandbox-group data-plane role**, or `./deploy.sh --worker` fails at
`aca sandboxgroup disk create` with a 403 — building the worker disk *is* the deploy, so this is not
something CI can skip. It is an ACA data-plane grant scoped to the one sandbox group, not Azure RBAC,
and Bicep cannot express it:

```bash
aca sandboxgroup role create --role "Container Apps SandboxGroup Data Owner" \
  --principal-id <CI SP object id> --group <sandbox-group>
```

The **OIDC federated credential needs no change** — it is scoped to the repository, branch and
environment, not to a resource group. `AZURE_CLIENT_ID` and `AZURE_TENANT_ID` stay as they are. You can
confirm which principal it is without reading any secret: the CI app is the one whose federated
credential subjects are `repo:<owner>/<repo>:…`.

> **On Windows / Git Bash**, prefix any `az` command taking a `--scope`/`--id` with `MSYS_NO_PATHCONV=1`.
> Otherwise MSYS rewrites `/subscriptions/…` into `C:/Program Files/Git/subscriptions/…` and the call
> fails with a thoroughly misleading `MissingSubscription`.

---

## 3. Point local deploy config at the new group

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

Leave `ORCHESTRA_API_URL` and `ORCHESTRA_SANDBOX_WORKER_MI_CLIENT_ID` unset. **Neither is knowable
until `--infra` has run** — that is why the GitHub secrets are updated in §6 rather than up front.

---

## 4. Deploy from your own account — and why it must be first

```bash
./deploy.sh                 # infra + worker + api + processor + entra
```

Or stepwise, which is easier to read when something fails:

```bash
./deploy.sh --infra           # Bicep: SQL, Service Bus, Key Vault, ACR, Container Apps, sandbox group, RBAC
./deploy.sh --job-token-key   # agent job-token signing key; both apps fail fast without it
./deploy.sh --worker          # worker image + sandbox disk
./deploy.sh --api             # API image (includes the SPA build) + entra
./deploy.sh --processor
```

**The first deploy has to come from an account with Owner or User Access Administrator, and yours is
that account.** Two things in this deploy assign roles, and a CI service principal normally cannot:

- Bicep's `manageRbacAssignments`, which `deploy.sh` resolves from `auto`. On an empty group there is
  no `api` container app to inspect, so it resolves to **true** and Bicep creates the role assignments.
- The sandbox data-plane roles in `step_roles`, via the `aca` CLI. That function **skips itself when
  it detects GitHub Actions**, with a comment saying these are "managed out-of-band (once, by an
  owner)".

This is why the local-first order is not just convenient, it is the intended split. After this run,
`auto` finds the Contributor assignment and resolves to **false**.

> **Two things about this flag are worth knowing.**
>
> It now gates *every* role assignment — `resources.bicep`'s AcrPull and the keyvault/messaging/storage
> modules were added in 2026-08, having previously been unconditional (§2). Keep it that way.
>
> And the `auto` detection is **wrong on Git Bash without `MSYS_NO_PATHCONV=1`**: the `--scope`
> argument gets rewritten to a Windows path, the lookup finds nothing, and `auto` resolves to `true`
> — so a local deploy attempts RBAC where CI would skip it. Fixed in `deploy.sh`, but it explains why
> a local run and a CI run of the same commit could take different paths. To reproduce CI's path
> deliberately:
>
> ```bash
> ORCHESTRA_MANAGE_RBAC_ASSIGNMENTS=false ./deploy.sh --infra
> ```

**`--job-token-key` is owner-only work, and CI skips it** (like `step_roles` and the Entra step). It
is created once and never rotated, and CI cannot read the vault — so its "already present" check
would come back false and it would try to create a key that exists, failing with `ForbiddenByRbac`.
Granting CI write access to that secret is the wrong fix: a pipeline bug could then invalidate every
unexpired agent token at once, with no recovery, because renewal requires a currently-valid token.

**Subscription Owner is not enough for `--job-token-key`.** Bicep grants *Key Vault Secrets User* to
the managed identities and nothing else; the operator's data-plane grant on the old vault was made
out-of-band and no template recreates it. Without it `--job-token-key` fails `ForbiddenByRbac` on
`setSecret`, and since both apps fail fast without the key, everything after it is wasted effort.
Grant yourself **Key Vault Secrets Officer** on the *new* vault before running it:

```bash
MSYS_NO_PATHCONV=1 az role assignment create \
  --assignee "<your-upn>" --role "Key Vault Secrets Officer" \
  --scope "/subscriptions/<sub-id>/resourceGroups/<new-rg>/providers/Microsoft.KeyVault/vaults/<new-vault>"
```

### Two settings without which sandboxes look fine and do nothing

Both fail *silently*: the sandbox provisions, the agent runs to completion, and the job sits at
`Running` for ever. In the portal this presents as a session whose Send button never enables — which
reads like a UI bug and is not one.

1. **`ORCHESTRA_API_URL` must be set in `deploy.local.env` and `--infra` re-run.** `OrcaSandboxEnv`
   falls back to `http://localhost:5000`, so the sandbox is told the API is itself and can never call
   back. It is an *output* of the first `--infra`, so this is necessarily a second pass.

2. **The sandbox needs Service Bus credentials, and by default that is its managed identity.**
   `AcaSandboxService` injects `SERVICE_BUS_NAMESPACE` (from `MESSAGING_HOST`) and the worker
   authenticates with the identity attached to the sandbox *group* — no secret involved. This
   requires **Data Sender + Data Receiver** for the worker MI on the namespace, granted by
   `messaging-roles.module.bicep`. Nothing to do by hand on a normal deploy.

   With neither the namespace nor a SAS string, the worker logs
   `Service Bus: DISABLED (stdout only)`, runs the whole turn, and emits every event to stdout where
   nothing is listening — so the job never leaves `Running`.

   If you ever fall back to SAS (the local emulator does, since it has no Entra identity): **do not
   copy `service-bus-connection` from the old vault** — it embeds the old namespace's endpoint and
   points the new environment at old infrastructure. Create one against the new namespace, and prefer
   a scoped rule over `RootManageSharedAccessKey`, which grants Manage over the whole namespace:

   ```bash
   az servicebus namespace authorization-rule create --namespace-name <new-ns> -g <new-rg> \
     --name sandbox-worker --rights Send Listen
   ```

   Key Vault is read into configuration at startup, so restart the API and Processor after changing
   any secret.

Then:

- Note the API FQDN and the worker MI client id from the `--infra` output.
- **Add the new API FQDN as a redirect URI on the Entra app registration**, alongside the old one.
  Skip this and sign-in fails with an *Entra* error rather than an Orchestra one, which is easy to
  misread as a broken deploy. It is a **SPA** redirect URI. Note that
  `az ad app update --set spa.redirectUris=…` does *not* work — it fails with
  `Couldn't find 'spa' in ''`. Use Graph, and send the full list including the existing entries:

  ```bash
  OBJ=$(az ad app show --id <client-id> --query id -o tsv)
  az rest --method PATCH --uri "https://graph.microsoft.com/v1.0/applications/$OBJ" \
    --headers "Content-Type=application/json" \
    --body '{"spa":{"redirectUris":["http://localhost:5173","https://<old-fqdn>","https://<new-fqdn>"]}}'
  ```
- Set `ORCHESTRA_API_URL` in `deploy.local.env` now that you know it.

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

### If you want `dedicated` mode, read this before you set it

**A freshly-seeded tenant cannot be pinned, and setting `dedicated` anyway locks everyone out —
including you.**

`001_baseline.sql` seeds `seedtenant01` with `IdpTenantId = NULL`, and **nothing in the product ever
writes that column** — it is only ever read, by `TenantRepository.GetByIdpTenantIdAsync`. Sign-in works
in shared mode only because of the default-tenant fallback in `CurrentPrincipal` step 3c, which is
deliberately disabled in dedicated mode (an unresolved token must be a hard deny, not a silent
admission into the pinned tenant).

So in dedicated mode the authentication-time check resolves your Entra `tid`, finds no tenant with that
`IdpTenantId`, and fails the token. The API stays healthy and refuses every request; the only way out
is another deploy. **Populate the column first:**

```sql
UPDATE Tenants SET IdpTenantId = '<your-entra-tenant-id>' WHERE Id = 'seedtenant01';
```

Getting a connection is its own obstacle: the server's Entra admin is the **`sql-admin-*` managed
identity**, not a human, so your own account is not authorised even though it is subscription Owner,
and `sqlcmd -G` cannot do MFA. `./deploy.sh --db-access` opens the firewall but does not grant you
access. The practical route is to swap the Entra admin to yourself, apply the update, and **swap it
back** — the managed identity must be restored, because the Bicep deployment script uses it to create
contained users on later runs:

```bash
az sql server ad-admin update -s <sql-server> -g <rg> \
  --display-name "<your-upn>" --object-id "<your-object-id>"
# ... apply the UPDATE, with a client that can use an az token ...
az sql server ad-admin update -s <sql-server> -g <rg> \
  --display-name "<sql-admin-mi-name>" --object-id "<sql-admin-mi-principal-id>"
```

Only then set `ORCHESTRA_TENANCY_MODE=dedicated` and `ORCHESTRA_TENANCY_TENANT_ID=seedtenant01` and
re-run `./deploy.sh --infra`. Verify **both** directions afterwards: that you can still sign in, and
that pinning genuinely rejects — a config that merely *looks* pinned is worse than shared.

> This is a product gap, not a deployment chore: there is no supported path from a seeded tenant to a
> pinnable one. Every dedicated deployment will hit it identically until something populates
> `IdpTenantId` — an invite-acceptance flow, a migration, or a deploy-time parameter.

---

## 6. Hand over to CI

Only now, with real values in hand, update the **repository** secrets:

| Secret | New value |
|---|---|
| `ORCHESTRA_AZURE_RESOURCE_GROUP` | `<new-rg>` |
| `ORCHESTRA_AZURE_LOCATION` | the new region, if it changed |
| `ORCHESTRA_API_URL` | the new API FQDN |
| `ORCHESTRA_SANDBOX_WORKER_MI_CLIENT_ID` | from the `--infra` output |
| `ORCHESTRA_SANDBOX_GROUP` | only if you changed it |
| `ORCHESTRA_FOUNDRY_RESOURCE` / `_PROJECT` | the new Foundry name — **always changes**, see §0 |

`AZURE_CLIENT_ID`, `AZURE_TENANT_ID` and `ORCHESTRA_AZURE_SUBSCRIPTION_ID` are unchanged.

**Check your `gh` token can do both jobs before you get here.** Writing secrets needs `repo`, which
you will already have; but if any unpushed commit touches `.github/workflows/**`, the push itself
needs the **`workflow`** scope and is otherwise rejected at the last moment:

```bash
gh auth status                                   # look at the scopes line
gh auth refresh -h github.com -s workflow        # interactive; do it early
```

```bash
gh secret set ORCHESTRA_AZURE_RESOURCE_GROUP
gh secret set ORCHESTRA_API_URL
gh secret set ORCHESTRA_SANDBOX_WORKER_MI_CLIENT_ID
gh secret list                                  # confirm the update timestamps moved
gh workflow enable deploy-azure.yml
```

Then push.

**What that first push will do:** the workflow picks its target from changed paths, and these commits
touch `infra/**`, so it resolves to **`full`** — infra, worker, api, processor and entra. That is
heavier than needed (you have just deployed all of it), but it is the right shape: it re-runs Bicep
idempotently against the group you just created, skips the RBAC it cannot do, and proves the CI path
end to end on an environment you have already verified by hand. Watch it:

```bash
gh run watch
```

If it fails at the Azure login or the first `az` call, the Contributor assignment from §2 is the first
thing to check.

---

## 7. Prove it — the Azure gate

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

## 8. Configured nowhere, and therefore inert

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

## 9. Retiring the old environment

Not part of this runbook, and deliberately not automated. Keep the old resource group until the new
one has been exercised properly — at minimum §6's first two items and a two-identity walkthrough.

When you do retire it, remember the Entra app registration is shared: remove only the old redirect
URI, not the registration.
