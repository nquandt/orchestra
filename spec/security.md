# Security

## Identity Model

Orchestra uses **managed identity everywhere**. No static credentials are stored in code, environment variables, container images, or Azure Key Vault (for the agent path). The goal: an attacker who gets a shell inside a worker sandbox finds nothing they can exfiltrate and use elsewhere.

---

## Entra ID Authentication

All user-facing surfaces (web app, CLI) require authentication against the Orchestra Entra ID app registration. Any valid member of the configured tenant can use the platform — no explicit role assignment is required.

### App Registration Setup (Azure Portal)

A **single app registration** covers both the SPA and the API:

| Setting | Value |
|---------|-------|
| Name | `Orchestra` (or similar) |
| Supported account types | **Single tenant** (this org only) |
| Platform | **Single-page application** — add redirect URIs for all environments |
| Redirect URIs | `http://localhost:5173` (Vite dev), `https://<prod-url>` |
| Expose an API | Add scope: `user_impersonation` → full URI becomes `api://<clientId>/user_impersonation` |
| Access token version | **2** (default for SPA) |

No client secret is needed — the SPA and CLI are both **public clients**.

Required config values (see [Configuration](#configuration) below):
- **Tenant ID** — found on the Entra ID overview page
- **Client ID** — the app registration's Application (client) ID

### `/api/auth/config` — Anonymous Config Endpoint

The API exposes `/api/auth/config` without authentication. It returns the MSAL configuration so that neither the SPA bundle nor the CLI binary need to have Entra IDs baked in at build time:

```json
{
  "tenantId": "<tenant-id>",
  "clientId": "<client-id>",
  "scopes": ["api://<client-id>/user_impersonation"]
}
```

The SPA fetches this on startup (`initializeMsal()` in `main.tsx`) before React renders. The CLI fetches it before every `orca login` and before every silent token refresh.

### Web App Authentication Flow

```
1. Browser loads / from Orchestra API (SPA static files)
2. main.tsx: fetch /api/auth/config → initialize MSAL PublicClientApplication
3. MSAL handles any pending redirect result (handleRedirectPromise)
4. App renders → AuthGuard checks useIsAuthenticated()
5. If not authenticated → instance.loginRedirect({ scopes }) → Entra ID login page
6. After login Entra redirects back to redirectUri (window.location.origin)
7. handleRedirectPromise() processes the code → stores tokens in sessionStorage
8. AuthGuard sees isAuthenticated = true → renders the app
9. api.ts apiFetch(): calls getAccessToken() → acquireTokenSilent() → attaches
   Authorization: Bearer <access_token> to every API request
10. API validates JWT: signature, issuer (single tenant), audience (api://<clientId>)
```

**SSE endpoints** (`/api/jobs/{id}/events`, `/api/events/stream`) use `EventSource`, which does not support custom headers. The token is passed as a `?access_token=` query parameter instead. The JWT Bearer middleware's `OnMessageReceived` event extracts it from the query string before validation.

### CLI Authentication Flow (Human Users)

The CLI uses the **OAuth 2.0 Device Code flow** — no browser required on the same machine:

```bash
$ orca login
Starting device code authentication...

To sign in, use a web browser to open https://microsoft.com/devicelogin
and enter the code XXXXXXXXX to authenticate.

✓ Logged in as Jane Smith <jane@yourcompany.com>
```

The token cache is stored at `~/.orca/token-cache.json` (MSAL serialized format). On subsequent commands, `getStoredToken()` in `src/lib/auth.js` silently refreshes the access token using the stored refresh token. The token is attached to every API request automatically — no need to set `ORCA_TOKEN` manually.

```bash
orca logout   # removes ~/.orca/token-cache.json
```

`orca whoami` shows both the environment context (job/task/project IDs) and the resolved Entra identity.

### CLI Authentication Flow (Worker Sandboxes)

Worker sandboxes run `orca` as part of the agent workflow. They do **not** use `orca login` — the orchestrator injects a pre-acquired token as an environment variable:

```
ORCA_TOKEN=<access_token>
```

`ORCA_TOKEN` takes priority over any cached token in `api.js`. The token is never written to disk inside the sandbox.

> **Orchestrator (implemented):** Before provisioning each sandbox, `AcaSandboxService` acquires an access token for the API using the API container app's managed identity (`DefaultAzureCredential` with scope `api://<clientId>/.default`) and injects it as `ORCA_TOKEN`. Run `./deploy.sh --entra` to configure Entra: creates `Orchestra.Worker` app role on the Orchestra app registration and assigns it to the API MI. Managed identities cannot be added to Expose API → Authorized client applications (that list only accepts other app registrations).

### API Authorization

All `/api/*` routes require authentication via a **fallback authorization policy** (`RequireAuthenticatedUser`). Two endpoints are explicitly exempted with `.AllowAnonymous()`:

| Endpoint | Reason |
|----------|--------|
| `GET /api/health` | Health probes from infrastructure |
| `GET /api/auth/config` | Required by SPA and CLI before they can obtain a token |

### Configuration

The API reads Entra configuration from `AzureAd:*` in `IConfiguration`:

```json
// appsettings.json
{
  "AzureAd": {
    "Instance": "https://login.microsoftonline.com/",
    "TenantId": "<YOUR-TENANT-ID>",
    "ClientId": "<YOUR-CLIENT-ID>",
    "Audience": "api://<YOUR-CLIENT-ID>"
  }
}
```

For local development, add these to `.env` (gitignored):

```bash
AZURE_AD_TENANT_ID=<your-tenant-id>
AZURE_AD_CLIENT_ID=<your-client-id>
```

The `.env` loader in `Program.cs` maps `AZURE_AD_TENANT_ID` → `AzureAd:TenantId` and `AZURE_AD_CLIENT_ID` → `AzureAd:ClientId`.

In Azure (ACA), set as environment variables or Key Vault references:

```
AzureAd__TenantId=<tenant-id>
AzureAd__ClientId=<client-id>
```

### Roles (Future)

Currently any authenticated member of the tenant has full access. To add role-based restrictions later:

1. Define App Roles in the app registration manifest (e.g. `Orchestra.User`, `Orchestra.Admin`)
2. Assign users or groups to roles in Azure Portal → Enterprise Applications → your app → Users and Groups
3. Add `.RequireRole("Orchestra.User")` to the fallback authorization policy or individual endpoints
4. The `roles` claim will be present in the JWT automatically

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
