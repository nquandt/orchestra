# Infrastructure migration baseline

Reference snapshot of Container App environment variables and RBAC **before** unified Bicep cutover. Use `./scripts/export-infra-baseline.sh` against a live resource group to capture JSON diffs.

## Expected API env vars (from deploy.sh + api.tmpl.yaml)

| Variable | Source |
|----------|--------|
| `ConnectionStrings__orchestradb-v2` | SQL MI auth connection string |
| `ConnectionStrings__messaging` | Service Bus endpoint (secret ref) |
| `ConnectionStrings__keyvault` | Key Vault URI (secret ref) |
| `ConnectionStrings__sessions` | Blob endpoint (secret ref) |
| `AZURE_CLIENT_ID` | App managed identity client ID |
| `Sandbox__Provider` | `aca` |
| `Sandbox__Group` | `orchestra-sandbox-group` |
| `Sandbox__ResourceGroup` | Deploy RG |
| `Sandbox__SubscriptionId` | Azure subscription |
| `Sandbox__Region` | e.g. `centralus` |
| `Sandbox__WorkerImage` | `{acr}/orchestra-worker:latest` |
| `ACA_SUBSCRIPTION`, `ACA_RESOURCE_GROUP`, `ACA_SANDBOX_GROUP`, `ACA_REGION` | aca CLI defaults |
| `ACA_SANDBOX_MANAGED_IDENTITY` | API MI client ID |
| `Foundry__ResourceId`, `Foundry__ProjectId` | Foundry account |
| `Orchestra__ApiUrl`, `Orchestra__PublicUrl` | Public API URL |
| `Orchestra__WorkerTimeoutMs`, `Orchestra__PromptTimeoutMs` | Timeouts |
| `AzureAd__TenantId`, `AzureAd__ClientId` | Entra (when set) |

## Expected Processor env vars

Same SQL + messaging connection strings; sandbox + ACA vars; `Orchestra__ApiUrl`; optional `KEYVAULT_URI`.

## RBAC (shell + Bicep)

| Principal | Role | Scope |
|-----------|------|-------|
| App MI | AcrPull, SB Data Owner, KV Secrets User, Storage Contributor | respective resources |
| App MI | db_owner | orchestradb-v2 |
| App MI | Contributor | Resource group |
| App MI | SandboxGroup Data Owner | orchestra-sandbox-group (aca CLI) |
| Processor MI | SandboxGroup Data Owner | orchestra-sandbox-group (aca CLI) |
| Worker MI | Cognitive Services OpenAI User | Foundry account |
| Worker MI | Key Vault Secrets User | Key Vault |

After unified Bicep, all rows except SandboxGroup Data Owner should be declared in `infra/main.bicep`.
