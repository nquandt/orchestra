# Prompt for the next agent — deploy a fresh Azure resource group

Copy everything below the line into a fresh session at `C:\repos\orchestra`.

---

You are deploying Orchestra to a **brand-new Azure resource group**, so that the 39 unpushed commits
on `main` land in a clean environment instead of forcing a destructive reset of the existing one.

**The owner has explicitly asked you to carry out this deployment on their behalf.** Creating cloud
resources costs money and is outward-facing, so the confirmation points in "Stop and ask" below are
not optional — but the deployment itself is authorised, and you should not keep re-asking whether to
proceed.

## Read first

[`DEPLOYING.md`](../DEPLOYING.md) **is the runbook and is authoritative.** Follow its steps in order.
Do not re-derive the plan from the scripts — it already encodes several things that are not obvious
from reading them, and re-deriving is how they get missed.

Supporting context, in the order it helps:
1. `DEPLOYING.md` — the runbook. Every step, in order, with the reasoning.
2. `HANDOFF.md` §4 — why the existing environment would otherwise need its database dropped.
3. `handoffs/HANDOFF-local-stack.md` §5 — the Azure-gate table: what a deployed environment must
   prove that the local stack cannot.
4. `AGENTS.md` § Deployments — the general deploy model, and § "Verify in the running system".

## Your environment is already set up

- **`az` is authenticated** as the owner's own account (a human, not the CI service principal) on the
  correct subscription. That is deliberate: the first deploy must come from an account with Owner or
  User Access Administrator, because Bicep creates role assignments and the sandbox data-plane roles
  have to be granted out-of-band. `DEPLOYING.md` §4 explains why.
- **`gh` is authenticated** to the repository. You will need it to disable/enable the deploy workflow
  and to set repository secrets. Check early that your token can write secrets — `gh secret list`
  works read-only, but setting requires more; find out before you are mid-deploy.
- `docker`, `dotnet`, `bun`, and the `aca` CLI should be on PATH. Verify before starting.

## Where configuration comes from

**Discover it from the running environment — do not guess, and do not ask the owner for values they
have already deployed.** The existing resource group has everything you need to reuse:

```bash
az group list -o table                                   # find the existing group
az containerapp list -g <old-rg> -o table                # api / processor, and the current FQDN
az acr list -g <old-rg> -o table
az containerapp show -n api -g <old-rg> \
  --query "properties.template.containers[0].env[?name=='AzureAd__ClientId'||name=='AzureAd__TenantId'||name=='Foundry__ResourceId'||name=='Foundry__ProjectId'].{n:name,v:value}" -o table
az account show --query '{sub:id, user:user.name}'
```

That yields the Entra tenant and client id, the Foundry resource and project, and the subscription —
all of which are **reused**, not recreated.

Two traps here:

- **There is no `deploy.local.env` in the repo.** It is gitignored and not present. You are creating
  it from `deploy.env.example` plus the values you discovered.
- **The root `.env` is NOT deploy configuration.** It holds Foundry credentials for the *local Docker
  stack*, and it points at a **different, personal Foundry resource** than the deployed one. Do not
  copy its values into `deploy.local.env`. Take the Foundry values from the deployed `api` container
  app instead.
- **GitHub secret values cannot be read back**, only their names. Everything must come from Azure.

## The things most likely to go wrong

All are covered in `DEPLOYING.md`; they are repeated here because each one has a silent or
misleading failure mode.

1. **The CI service principal has no rights on the new group.** The principal behind the
   `AZURE_CLIENT_ID` secret is scoped to the *old* resource group, and creating a new one carries
   nothing over. Grant it Contributor on the new group (§2) or CI's first run dies right after login.
   The OIDC federated credential needs no change — it is scoped to repo/branch/environment.
2. **`deploy.sh` does not create the resource group.** `az deployment group create` requires it to
   exist. Create it first.
3. **`ORCHESTRA_API_URL` and `ORCHESTRA_SANDBOX_WORKER_MI_CLIENT_ID` are outputs of `--infra`.** They
   cannot be set before deploying, which is why the GitHub secrets are updated *after* the local
   deploy, in one pass (§6), not before.
4. **The new API FQDN must be added as a redirect URI on the Entra app registration**, alongside the
   existing one. Miss it and sign-in fails with an *Entra* error that reads like a broken deploy.
5. **The first principal to authenticate owns the tenant's default team** (ADR-18 decision 5), and
   nothing can appoint an owner afterwards. The owner should make that first authenticated request,
   not you. Flag it and confirm before anyone else touches the new environment.
6. **Never rotate `job-token-signing-key`.** Creating it fresh in the new Key Vault is correct;
   rotating it later invalidates every unexpired agent token at once and renewal cannot recover,
   because renewal requires a currently-valid token.

## Stop and ask

- **Before creating any Azure resource** — confirm the new resource group name and region with the
  owner, and that they want to proceed. Resources cost money from that moment.
- **Before pushing to `main`.** Pushing is what hands control to CI, and these commits touch
  `infra/**`, so the workflow resolves its target to `full`. Confirm the local deploy is verified
  first.
- **If anything about the old environment would be modified or deleted.** It must keep running. The
  owner retires it themselves, later, and that is explicitly not your call.
- If a step fails in a way the runbook does not describe, stop and report rather than improvising
  around it — a half-deployed environment is harder to reason about than a failed step.

## Definition of done

1. The new resource group exists and holds a complete Orchestra environment.
2. `./deploy.sh` completed from the owner's account, with role assignments made.
3. The API answers, the portal loads, and sign-in works with a real Entra identity.
4. The owner has made the first authenticated request and owns the default team; `orca team members
   <teamId>` confirms it.
5. Repository secrets updated (§6), the deploy workflow re-enabled, and the push done — with the
   resulting CI run watched to completion, not just started.
6. As much of the Azure-gate table (`handoffs/HANDOFF-local-stack.md` §5) as you can drive is
   checked, and what you could not check is written down. **Real identity end to end** and
   **cross-tenant isolation at the endpoint layer** are the two that matter most; they are the reason
   a second environment was wanted at all, and neither has ever run.
7. `DEPLOYING.md` updated wherever reality differed from it. A runbook that no longer matches what
   happens is the same liability as a stale spec — the repo's standing rule applies.

Finish by reporting: the new resource group and API URL, what you verified versus what you could not,
anything that surprised you, and what remains before the old environment can be retired.

## Ground rules

- **Commit with `--no-gpg-sign`** — GPG hangs in this repo.
- Do not push until the confirmation point above.
- Do not weaken or work around any access-control behaviour to make a deploy succeed. If sign-in or
  authorisation misbehaves in the new environment, that is a finding, not an obstacle.
