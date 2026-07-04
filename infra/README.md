# Orchestra Azure infrastructure

Unified Bicep stack for cloud deploy. Local dev uses [docker-compose.yaml](../docker-compose.yaml) + [dev.sh](../dev.sh).

## Deploy

```bash
cp deploy.env.example deploy.local.env   # fill in Azure values
./deploy.sh --infra                       # provision / update all Azure resources
./deploy.sh --api --processor --worker    # build and push images
./deploy.sh --entra                       # Entra ORCA_TOKEN setup
```

Full bootstrap: `./deploy.sh` (no flags).

## Entry point

| File | Purpose |
|------|---------|
| [main.bicep](main.bicep) | RG-scoped stack: SQL, Service Bus, KV, Storage, ACR, ACA env, Container Apps, sandbox group |
| [main.parameters.json](main.parameters.json) | Default parameter values (CI/local reference) |
| [container-apps/](container-apps/) | `api` + `processor` Container App definitions |
| [baseline/](baseline/) | Migration reference for env vars / RBAC |

## Parameters (from deploy.local.env)

| Parameter | Env var |
|-----------|---------|
| `subscriptionId` | `ORCHESTRA_AZURE_SUBSCRIPTION_ID` |
| `location` | `ORCHESTRA_AZURE_LOCATION` |
| `sandboxGroupName` | `ORCHESTRA_SANDBOX_GROUP` |
| `foundryResource` | `ORCHESTRA_FOUNDRY_RESOURCE` |
| `foundryProject` | `ORCHESTRA_FOUNDRY_PROJECT` |
| `entraTenantId` | `ORCHESTRA_ENTRA_TENANT_ID` |
| `entraClientId` | `ORCHESTRA_ENTRA_APP_CLIENT_ID` |
| `apiUrl` | `ORCHESTRA_API_URL` (optional) |
| `useExistingSandboxGroup` | auto-detect in `deploy.sh` / CI; set `ORCHESTRA_USE_EXISTING_SANDBOX_GROUP=true\|false` to override |

### Sandbox group (brownfield)

The preview `Microsoft.App/sandboxGroups` API rejects partial PUTs that strip read-only fields (`allowedLocations`, `managementEndpoint`). For existing groups, Bicep uses **`existing`** references only — no create/update. Greenfield (`useExistingSandboxGroup=false`) still uses [modules/sandbox-group.bicep](modules/sandbox-group.bicep).

## What-if (local or CI)

```bash
az deployment group what-if \
  --resource-group "$ORCHESTRA_AZURE_RESOURCE_GROUP" \
  --template-file infra/main.bicep \
  --parameters location=centralus subscriptionId=$ORCHESTRA_AZURE_SUBSCRIPTION_ID
```

PRs touching `infra/**` run what-if automatically via [.github/workflows/ci-pr.yml](../.github/workflows/ci-pr.yml).

## Outside Bicep

These remain in [deploy.sh](../deploy.sh):

- Docker image build + ACR push
- Sandbox worker disk (`aca sandboxgroup disk create`)
- Entra Graph app-role assignment
- Developer SQL firewall (`--db-access`)
