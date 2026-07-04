# S-02: pi-azure-foundry + Managed Identity in ACA Sandbox

**Date:** 2026-06-04  
**Status:** ❌ Blocked — three independent blockers prevent a green path today  
**Sandbox used:** `45ff015a-f781-441f-a770-2615b13e4b42` (ubuntu, deleted after spike)

---

## Summary

The spike intended to verify that `pi-azure-foundry` (an npm extension) can authenticate to Azure AI Foundry using the sandbox group's system-assigned managed identity. All three prerequisites failed:

1. **`pi-azure-foundry` is not published on npm** — the package returns 404 from the public registry.
2. **The Foundry resource has zero model deployments** — nothing to call even if auth worked.
3. **The sandbox group's managed identity has no role assignments** — the IMDS token endpoint inside sandboxes returns HTTP 500.

---

## Step-by-Step Findings

### 1. Foundry Resources (`<your-foundry-rg>`)

One resource found:

| Field | Value |
|-------|-------|
| Name | `foundryproj2` |
| Kind | AIServices / S0 |
| Endpoint (AI Foundry) | `https://foundryproj2.services.ai.azure.com/` |
| Endpoint (OpenAI legacy) | `https://foundryproj2.openai.azure.com/` |
| Public network access | Enabled |
| Deployments | **None** |

```bash
az cognitiveservices account deployment list -g <your-foundry-rg> -n <your-foundry-account>
# → []
```

**Blocker:** No model deployments exist. Even with working auth, pi would have nothing to route to.

---

### 2. Sandbox Group Managed Identity

The sandbox group **does** have a system-assigned MI:

```json
{
  "principalId": "74cf6140-03a8-405d-bf53-0a2eaa4c6334",
  "tenantId": "<your-entra-tenant-id>",
  "type": "SystemAssigned"
}
```

However, it has **zero role assignments** — not on the Foundry resource, not at the subscription level:

```bash
az role assignment list \
  --assignee 74cf6140-03a8-405d-bf53-0a2eaa4c6334 \
  --all -o json
# → []
```

**Blocker:** The MI exists but has no permissions. It needs at minimum the `Cognitive Services OpenAI User` role on `foundryproj2`.

---

### 3. MI Token Acquisition from Inside Sandbox

A sandbox was created (`ubuntu` disk image) and the standard ACA IMDS-like endpoint was tested:

```
IDENTITY_ENDPOINT=http://100.64.100.2/msi/token
IDENTITY_HEADER=<injected by ACA>
```

```bash
curl "$IDENTITY_ENDPOINT?resource=https://cognitiveservices.azure.com/&api-version=2019-08-01" \
  -H "X-IDENTITY-HEADER: $IDENTITY_HEADER"
# → HTTP 500 Internal Server Error (empty body)
```

**Blocker:** The token endpoint returns 500. This is consistent with the MI having no role assignments (or possibly the sandbox not being wired to the sandbox group's system-assigned MI — that mapping may require explicit configuration). Either way, no bearer token can be obtained.

---

### 4. `pi-azure-foundry` npm Package

The package is not available on the public npm registry:

```
npm ERR! 404 Not Found - GET https://registry.npmjs.org/pi-azure-foundry - Not found
```

Checked under alternate scopes: `@earendil-works/pi-azure-foundry` and `@pi/azure-foundry` — both 404.

**Blocker:** Cannot install the extension. The pi docs (`providers.md`) describe Azure OpenAI integration via env vars but have no reference to a `pi-azure-foundry` extension.

---

### 5. What pi's Azure OpenAI Provider Actually Needs

Pi ships a built-in Azure OpenAI provider (no extension needed). It is configured via environment variables:

```bash
export AZURE_OPENAI_API_KEY=<key or bearer token>
export AZURE_OPENAI_BASE_URL=https://foundryproj2.services.ai.azure.com
export AZURE_OPENAI_DEPLOYMENT_NAME_MAP=gpt-4o=<deployment-name>
```

There is currently **no built-in managed identity / `azure-identity` auth path** documented in pi's providers — it expects an explicit API key.

---

## What Needs to Be Done Before This Can Work

### A. Foundry: Create a Model Deployment

```bash
az cognitiveservices account deployment create \
  -g <your-foundry-rg> -n <your-foundry-account> \
  --deployment-name gpt-4o \
  --model-name gpt-4o \
  --model-version 2024-11-20 \
  --model-format OpenAI \
  --sku-name Standard \
  --sku-capacity 10
```

### B. Grant MI the Required Role on Foundry

```bash
az role assignment create \
  --assignee 74cf6140-03a8-405d-bf53-0a2eaa4c6334 \
  --role "Cognitive Services OpenAI User" \
  --scope /subscriptions/<your-subscription-id>/resourceGroups/<your-foundry-rg>/providers/Microsoft.CognitiveServices/accounts/<your-foundry-account>
```

### C. Verify Token Acquisition (after B)

Inside a sandbox:
```bash
curl "$IDENTITY_ENDPOINT?resource=https://cognitiveservices.azure.com/&api-version=2019-08-01" \
  -H "X-IDENTITY-HEADER: $IDENTITY_HEADER"
# Expect: {"token_type":"Bearer","access_token":"...","expires_in":"..."}
```

### D. Resolve the `pi-azure-foundry` Package Question

Options:
- Clarify the correct package name / registry (private npm registry?)
- Use pi's built-in Azure OpenAI provider with a token exchange script that fetches MI token and sets `AZURE_OPENAI_API_KEY` at sandbox startup
- Build a custom pi extension that wraps `@azure/identity`'s `ManagedIdentityCredential`

---

## Workaround Path (No Extension Required)

Until `pi-azure-foundry` is resolved, pi can be driven against Foundry using the built-in Azure OpenAI provider + a startup script that fetches the MI bearer token:

```bash
# entrypoint.sh injected at sandbox create time
TOKEN=$(curl -s "$IDENTITY_ENDPOINT?resource=https://cognitiveservices.azure.com/&api-version=2019-08-01" \
  -H "X-IDENTITY-HEADER: $IDENTITY_HEADER" | python3 -c 'import json,sys; print(json.load(sys.stdin)["access_token"])')

export AZURE_OPENAI_API_KEY="$TOKEN"
export AZURE_OPENAI_BASE_URL="https://foundryproj2.services.ai.azure.com"
export AZURE_OPENAI_DEPLOYMENT_NAME_MAP="gpt-4o=gpt-4o"

pi
```

This requires blockers A and B to be resolved first.

---

## Environment

| Item | Value |
|------|-------|
| Subscription | `<your-subscription-id>` |
| Resource group | `rg-c240` |
| Sandbox group | `sandbox-group-c240` |
| Region | `centralus` |
| Foundry resource | `<your-foundry-account>` in `<your-foundry-rg>` |
| Sandbox group MI principal | `74cf6140-03a8-405d-bf53-0a2eaa4c6334` |
| pi version tested | `@earendil-works/pi-coding-agent` (latest as of 2026-06-04) |
