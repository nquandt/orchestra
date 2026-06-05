# Security

## Identity Model

Orchestra uses **managed identity everywhere**. No static credentials are stored in code, environment variables, container images, or Azure Key Vault (for the agent path). The goal: an attacker who gets a shell inside a worker sandbox finds nothing they can exfiltrate and use elsewhere.

---

## Identity Principals

| Principal | Type | Purpose |
|-----------|------|---------|
| **User** | Entra ID user | Authenticates to web frontend via MSAL |
| **Orchestrator API** | User-assigned managed identity | Calls ACA Sandbox API, Azure SQL, Service Bus, Blob Storage |
| **Worker Sandbox Group** | System-assigned managed identity (on sandbox group) | Used by pi-azure-foundry inside each sandbox; ADO clone |
| **ADO System Identity** | Entra service principal (requested from Entra team) | Read access to Azure DevOps repos; assigned to sandbox managed identity |

---

## Authentication Flows

### User → Frontend → Orchestrator
1. User hits frontend → redirected to Entra ID login (MSAL redirect flow)
2. Frontend receives `id_token` + `access_token` (audience = Orchestrator API app registration)
3. All API calls include `Authorization: Bearer <access_token>`
4. Orchestrator validates JWT: signature, issuer, audience, `scp`/`roles` claims

### Orchestrator → Azure Services
Orchestrator runs as a managed identity in ACA (or locally via `az login` in dev):
- **ACA Sandbox API:** managed identity token for `https://management.azure.com/`
- **Azure SQL:** managed identity (no connection string password)
- **Service Bus:** managed identity
- **Blob Storage:** managed identity

### Worker Sandbox → Azure AI Foundry
pi-azure-foundry uses `DefaultAzureCredential`:
```json
{ "auth": { "type": "azure-identity" } }
```
Inside the sandbox, `DefaultAzureCredential` resolves to the sandbox group's **system-assigned managed identity** via the Azure IMDS endpoint (`169.254.169.254`). No token is written to disk.

**RBAC grant required:**
```
Sandbox Group Managed Identity
  → Azure AI Foundry resource
  → Role: "Cognitive Services OpenAI User" (or equivalent Foundry RBAC role)
```

### Worker Sandbox → Azure DevOps (repo clone)
ADO does not natively support managed identity for HTTPS git clone (as of 2025). Options:

| Option | Mechanism | Notes |
|--------|-----------|-------|
| **A. System service principal + PAT (short-lived)** | Orchestrator generates a short-lived PAT for the SP using ADO REST API; injects it as a git credential helper env var at sandbox start; PAT TTL = job duration | Requires ADO SP with `vso.code` scope. PAT lives only in memory (env var), never written to disk. |
| **B. Git Credential Manager + AAD token** | GCM in the worker image fetches an AAD token for ADO using the managed identity | Cleanest, but GCM + MI integration for ADO has rough edges — needs testing |
| **C. Orchestrator proxies clone** | Orchestrator (which has ADO access) clones the repo and `aca sandbox fs write`s a tarball into the sandbox | Simple but slow for large repos |

**MVP recommendation:** Option A — short-lived PAT injected at sandbox start time, written to git credential cache in memory only. Evaluate Option B post-MVP.

> 🔑 **Action required:** Request Entra team create a service principal with ADO `vso.code` read scope. Add its client ID to Orchestrator config (secret stored in Azure Key Vault, accessed by Orchestrator managed identity).

---

## Egress Policy (Worker Sandboxes)

Default posture: **Deny all outbound**. Explicit allow-list per job type.

### MVP Allow-list
```yaml
default: Deny
rules:
  # Azure AI Foundry
  - host: "*.services.ai.azure.com"
    ports: [443]
  # Azure DevOps (clone + API)
  - host: "*.visualstudio.com"
    ports: [443]
  - host: "dev.azure.com"
    ports: [443]
  - host: "*.azure.com"    # covers IMDS, management, etc.
    ports: [443]
  # Azure Blob (session artifacts)
  - host: "*.blob.core.windows.net"
    ports: [443]
```

### Token Swap (Optional, V2)
ACA Sandboxes support header injection on egress (the token-swap pattern). In V2, we can use this to inject ADO credentials at the network layer, so no token ever enters the sandbox process:
```yaml
- host: "dev.azure.com"
  headerTransform:
    Authorization: "Bearer <TOKEN>"
```

---

## Secrets Management

| Secret | Where stored | How accessed |
|--------|-------------|--------------|
| ADO SP client secret | Azure Key Vault | Orchestrator managed identity reads at startup |
| Azure SQL connection string | Aspire / ACA env var (managed identity auth — no password) | N/A — passwordless |
| Service Bus connection | Managed identity | N/A — passwordless |
| Foundry resource/project IDs | Baked into worker image (non-secret identifiers) | Config file |
| Entra app registration client ID | App config (non-secret) | Config file |

**What is NOT a secret:**
- Foundry resource ID / project ID (just names/identifiers)
- pi-azure-foundry config file
- ACA sandbox group name / ID

---

## Threat Model (Brief)

| Threat | Mitigation |
|--------|-----------|
| Agent executes malicious code | Sandbox isolation (hardware microVM), deny-default egress |
| Exfiltrate credentials from sandbox | No credentials on disk; managed identity tokens are ephemeral and scoped |
| User accesses another user's jobs | Orchestrator enforces `userId` ownership on all job operations |
| Prompt injection via repo content | Out of scope for MVP — document as known risk |
| Sandbox escape | ACA Sandbox hardware isolation (hypervisor-level), not just container |

---

## Open Security Questions

- [ ] Does ACA Sandbox system-assigned MI work for Foundry RBAC? (Need to test `DefaultAzureCredential` resolving IMDS inside sandbox)
- [ ] What ADO RBAC role allows read access to repos without admin privileges?
- [ ] Can GCM (option B) be configured to use managed identity for ADO auth inside a Linux sandbox?
- [ ] Should user tokens be forwarded to ADO (delegated access) or always use the system SP?
