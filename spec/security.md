# Security

## Identity Model

Orchestra uses **managed identity everywhere**. No static credentials are stored in code, environment variables, container images, or Azure Key Vault (for the agent path). The goal: an attacker who gets a shell inside a worker sandbox finds nothing they can exfiltrate and use elsewhere.

---

## Entra ID Authentication

All user-facing surfaces (web app, CLI) require authentication against the Orchestra Entra ID app registration.

> **Authorization is not yet implemented.** Today any valid member of the configured tenant can use the platform *and see everything in it* — no explicit role assignment is required and no row is scoped to anyone. The access model that fixes this (principals, teams, per-project grants, private-by-default sessions, agent capability + spend governance) is specified in [openspecs/access-control.md](openspecs/access-control.md) and recorded as ADR-16. Sections below describing roles or ownership enforcement are marked with their current status.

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

The token cache is stored at `~/.orca/token-cache.json` (MSAL serialized format). On subsequent commands, `resolveToken()` in `src/lib/auth.js` tries sources in order:

1. `ORCA_TOKEN` / `--token` (worker sandboxes — always wins)
2. MSAL cache from `orca login` (silent refresh)
3. `DefaultAzureCredential` (local dev only — uses `az login` after `./deploy.sh --entra`; **skipped** when `ORCA_JOB_ID` is set)

No need to export `ORCA_TOKEN` manually for local debugging if you have run `orca login` or `az login`.

```bash
orca logout   # removes ~/.orca/token-cache.json
```

`orca whoami` shows both the environment context (job/task/project IDs) and the resolved Entra identity.

### CLI Authentication Flow (Worker Sandboxes)

Worker sandboxes run `orca` as part of the agent workflow. They do **not** use `orca login` — the orchestrator injects a pre-acquired token as an environment variable:

```
ORCA_TOKEN=<access_token>
```

`ORCA_TOKEN` takes priority over any cached token or Azure credential chain in `api.js`. Azure credential fallback is disabled when `ORCA_JOB_ID` is set. The token is never written to disk inside the sandbox.

> **Orchestrator (implemented):** Before provisioning each sandbox, `AcaSandboxService` acquires an access token for the API using the API container app's managed identity (`DefaultAzureCredential` with scope `api://<clientId>/.default`) and injects it as `ORCA_TOKEN`. Run `./deploy.sh --entra` to configure Entra: creates `Orchestra.Worker` app role on the Orchestra app registration and assigns it to the API MI. Managed identities cannot be added to Expose API → Authorized client applications (that list only accepts other app registrations).
>
> **Developer az CLI (implemented):** `./deploy.sh --entra` also pre-authorizes **Microsoft Azure CLI** (``) for the `user_impersonation` scope, so `az account get-access-token --resource api://<clientId>` works after `az login` without a separate consent prompt.

### Azure CLI pre-authorization (developer access)

Orchestra has **two separate Entra mechanisms** for calling the API. They solve different problems:

| Mechanism | Who | How tokens are acquired | Configured by |
|-----------|-----|-------------------------|---------------|
| **App role** `Orchestra.Worker` | API managed identity → worker sandboxes | Client credentials: `api://<clientId>/.default` → injected as `ORCA_TOKEN` | `./deploy.sh --entra` (step 1) |
| **Pre-authorized client** | Developers with `az login` | Delegated: `az account get-access-token --resource api://<clientId>` | `./deploy.sh --entra` (step 2) |

Managed identities **cannot** be added to **Expose an API → Authorized client applications** — that list only accepts other app registrations (including Microsoft first-party apps). Workers therefore use the app role path, not pre-auth.

#### Why pre-auth Azure CLI?

Without pre-authorization, `az account get-access-token --resource api://<clientId>` fails with `AADSTS65001` (user/admin has not consented). Pre-authorizing Azure CLI on the Orchestra app registration is the portal equivalent of **Expose an API → Add a client application → Microsoft Azure CLI → select `user_impersonation`**. After that, any user who has run `az login` can mint Orchestra API tokens from scripts without a one-time consent dialog.

#### Correct Azure CLI app ID (important)

Microsoft publishes several similar-looking IDs. **Use the one that exists as a service principal in your tenant**, not whatever blog post you read first.

```bash
# Find the SP in *your* tenant (after az login has been used at least once)
az ad sp list \
  --filter "displayName eq 'Microsoft Azure CLI'" \
  --query "[].{appId:appId, displayName:displayName}" -o table
```

In our tenant the correct value is:

| App | Client ID |
|-----|-----------|
| **Microsoft Azure CLI** (use this) | `04b07795-8ddb-461a-bbee-02f9e1bf7b46` |
| Wrong ID often cited online | `04b07795-8ddb-461a-bbee-02f9e1bbf23b` |

Using the wrong ID yields Graph error `InvalidAppId: Property PreAuthorizedApplication references applications … that cannot be found`.

#### Automated setup (`deploy.sh --entra`)

Step 7 in `deploy.sh` (`step_entra_auth`) is idempotent and does two things:

1. **Worker path (unchanged):** Ensures app role `Orchestra.Worker` exists and assigns it to the API container app's managed identity.
2. **Developer path (new):** Adds Azure CLI to `api.preAuthorizedApplications` for the `user_impersonation` scope.

Constants at the top of `deploy.sh` (loaded from `deploy.local.env` — see `deploy.env.example`):

```bash
ENTRA_APP_CLIENT_ID="${ORCHESTRA_ENTRA_APP_CLIENT_ID}"
ENTRA_AZCLI_CLIENT_ID="04b07795-8ddb-461a-bbee-02f9e1bf7b46"  # Microsoft Azure CLI (public)
```

Apply:

```bash
az account set --subscription "$ORCHESTRA_AZURE_SUBSCRIPTION_ID"
./deploy.sh --entra
```

Implementation notes (why not plain `az ad app update --set`):

- `az ad app update --set api.preAuthorizedApplications=…` fails on nested JSON properties (known MS Graph migration limitation).
- The script reads the existing `api` object, merges `preAuthorizedApplications` in Python (preserving other entries and scopes), then PATCHes via `az rest`:

```bash
az rest --method PATCH \
  --uri "https://graph.microsoft.com/v1.0/applications/$APP_OBJECT_ID" \
  --headers "Content-Type=application/json" \
  --body '{"api": { ...existing api fields..., "preAuthorizedApplications": [
    {"appId":"04b07795-8ddb-461a-bbee-02f9e1bf7b46",
     "delegatedPermissionIds":["<user_impersonation-scope-id>"]}
  ]}}'
```

The scope ID is read dynamically from the app registration (`api.oauth2PermissionScopes[?value=='user_impersonation'].id`).

#### Manual setup (Azure Portal)

If you prefer the portal:

1. **Entra ID → App registrations → Orchestra**
2. **Expose an API → Authorized client applications → Add a client application**
3. Client ID: `04b07795-8ddb-461a-bbee-02f9e1bf7b46` (Microsoft Azure CLI)
4. Authorized scopes: **`user_impersonation`**
5. Save

#### Verify

```bash
# 1. Confirm pre-auth is on the app registration
az ad app show --id "$ORCHESTRA_ENTRA_APP_CLIENT_ID" \
  --query api.preAuthorizedApplications -o json

# 2. Mint a token (requires az login first)
TOKEN=$(az account get-access-token \
  --resource "api://$ORCHESTRA_ENTRA_APP_CLIENT_ID" \
  --query accessToken -o tsv)

# 3. Call the API
curl -s -H "Authorization: Bearer $TOKEN" \
  "$ORCA_API_URL/api/jobs" | head
```

Expected: pre-auth JSON lists Azure CLI + scope ID; token acquisition succeeds; `/api/jobs` returns HTTP 200.

#### What this does *not* cover

- **`orca login`** still uses the Orchestra app registration itself as the public client (device code flow). Pre-auth for Azure CLI does not replace `orca login`; it only enables `az account get-access-token`.
- **CI/service principals** need their own app registration pre-authorized (or admin consent), not Azure CLI.
- **Worker sandboxes** continue to use `ORCA_TOKEN` from the API MI app role — unrelated to Azure CLI pre-auth.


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

### Authorization (planned — ADR-16)

Currently any authenticated member of the tenant has full access to every resource. The replacement is **not** Entra app roles: coarse tenant-wide roles (`Orchestra.User` / `Orchestra.Admin`) cannot express "this team's projects", "this session is private", or "this agent may read but not open PRs", and they put membership management in the Azure Portal rather than in the product.

Instead, [openspecs/access-control.md](openspecs/access-control.md) specifies application-level authorization:

- **Tenants** are the isolation boundary. One codebase runs two postures: `shared` (multi-tenant public host) and `dedicated` (pinned to one tenant, rejecting all others at authentication, with its own deployment, database, Service Bus, and sandbox pool). Tenancy resolves from the IdP tenant claim — never from a header, path, or body — and the tenant predicate applies in *both* modes, so `dedicated` isolation never depends on the code that enforces it.
- **Principals** — one table for humans and agent identities, so both flow through identical authorization code.
- **Teams** own projects; jobs, tasks, and events inherit project access. Cross-team access is an explicit per-project grant.
- **Visibility defaults key on the actor** — human remote sessions are private (widened only by an explicit share: `viewer` watches, `collaborator` may steer), while agent and system jobs default to team-visible so a fleet can be supervised.
- **Agent identities** are declared in `.orchestra/agents/*.md` and reconciled from the repo — so widening an agent's authority is a reviewable PR — with grants at `tenant`, `team`, or `project` scope, a default-deny capability set, and spend/rate caps.
- **An append-only audit log** records authority changes (grants, capabilities, limits, shares, cap breaches, non-human merges), answering what a principal was permitted to do at a past moment.
- **Enforcement is in the data layer** — every repository call takes a required `AccessScope`, so unauthorized rows are unreachable by construction rather than by remembering an endpoint check.

The Entra token remains the authentication input: `tid` maps to a `Tenants` row and `oid` to a `Principals` row provisioned just-in-time on first sight. All provider-specific claim handling sits behind a single `ITenantIdentityResolver`, so today's registration (switched to multi-tenant) covers `dedicated` deployments, and the shared host's self-serve broker (WorkOS AuthKit) slots in behind the same seam later — with the Entra-direct path retained permanently for sovereign or air-gapped deployments that will not accept an external auth dependency. See also the [worker credential change](#worker-sandbox-tokens-planned) below.

### Worker sandbox tokens (planned — ADR-16)

The shared `Orchestra.Worker` app-role token described above is a single machine credential: identical for every job, carrying no user claim, granting the full API surface, and bounded by nothing. A sandbox that asserts a different `ORCA_JOB_ID` is indistinguishable from one that does not.

ADR-16 replaces it with short-lived **job-bound tokens** minted at sandbox provision time, whose subject is the acting agent identity's principal and whose claims pin `tenant_id`, `job_id`, and the resolved capability set. The persistent identity carries governance and audit continuity; the per-job token carries binding and blast radius.

---

## Identity Principals

| Principal | Type | Purpose |
|-----------|------|---------|
| **User** | Entra ID user | Authenticates to web frontend via MSAL |
| **Orchestrator API** | User-assigned managed identity | Calls ACA Sandbox API, Azure SQL, Service Bus, Blob Storage |
| **Worker Sandbox Group** | System-assigned managed identity (on sandbox group) | Used by the agent's Foundry model provider inside each sandbox; ADO clone |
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
The agent's Foundry model provider uses `DefaultAzureCredential`:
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
- Foundry model provider config file
- ACA sandbox group name / ID

---

## Threat Model (Brief)

| Threat | Mitigation |
|--------|-----------|
| Agent executes malicious code | Sandbox isolation (hardware microVM), deny-default egress |
| Exfiltrate credentials from sandbox | No credentials on disk; managed identity tokens are ephemeral and scoped |
| User accesses another user's jobs | ⚠️ **Not mitigated today** — every authenticated tenant member can read and steer every job and session. Planned: repository-level access scoping per [openspecs/access-control.md](openspecs/access-control.md) (ADR-16) |
| Prompt injection via repo content | Out of scope for MVP — document as known risk |
| Sandbox escape | ACA Sandbox hardware isolation (hypervisor-level), not just container |

---

## Open Security Questions

- [ ] Does ACA Sandbox system-assigned MI work for Foundry RBAC? (Need to test `DefaultAzureCredential` resolving IMDS inside sandbox)
- [ ] What ADO RBAC role allows read access to repos without admin privileges?
- [ ] Can GCM (option B) be configured to use managed identity for ADO auth inside a Linux sandbox?
- [ ] Should user tokens be forwarded to ADO (delegated access) or always use the system SP?
