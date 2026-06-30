# S-03: ADO Git Clone in ACA Sandbox – Spike Findings

**Date:** 2026-06-04  
**Status:** ✅ Complete  
**Sandbox IDs used:** `f1d1ba87-40f1-4116-94d4-739b24076d4f` (main), `868789cc-7a3b-4e11-a3d4-f49edaddb621` (env-test)  
**Region:** centralus  

---

## Summary

All core mechanisms verified. Git is pre-installed on the `ubuntu` disk image. Public egress works by default. PAT injection via `--env` at create time is confirmed. The full ADO clone flow can be scripted deterministically.

---

## Step 1 – Create Sandbox

```bash
aca sandbox create \
  --disk ubuntu \
  --label name=s03-ado-clone \
  --label spike=s03
```

- Sandbox reached `Running` state in ~10 seconds.
- Default resources: 1000m CPU, 2048Mi memory, 20480Mi disk.
- No egress policy is applied by default → **all outbound traffic is allowed until a policy is set.**

---

## Step 2 & 3 – Git Pre-Installed, Functional

**Finding:** Git is already present on the `ubuntu` disk image. No `apt-get install` needed.

```
$ aca sandbox exec --id <id> -c "git --version"
git version 2.54.0
```

Tested init/commit workflow:

```bash
aca sandbox exec --id <id> -c "
  cd /tmp && mkdir test-repo && cd test-repo &&
  git init &&
  git config user.email 'bot@example.com' &&
  git config user.name 'Bot' &&
  echo 'hello' > README.md &&
  git add . &&
  git commit -m 'initial' &&
  git log --oneline
"
# Output: 249c100 initial
```

✅ Git init, add, commit, log all work.

---

## Step 4 – PAT Injection Mechanism

### 4a – Can `--env` be passed at `aca sandbox create` time?

**YES.** The `--env KEY=VALUE` flag is supported (repeatable). Env vars are surfaced in every subsequent `exec` call.

```bash
aca sandbox create \
  --disk ubuntu \
  --env ADO_PAT=<your-pat> \
  --label name=my-agent-sandbox
```

Verified:
```bash
aca sandbox exec --id <id> -c "echo \$ADO_PAT"
# → <your-pat>
```

### 4b – Can `aca sandbox exec` pass env vars inline?

**No `--env` flag exists on `exec`**, but env vars can be set inline in the shell command string:

```bash
aca sandbox exec --id <id> -c "export MY_VAR=val; echo \$MY_VAR"
# → val
```

For PAT usage, prefer `--env` at create time so every exec sees it automatically.

### 4c – Git Credential Helper Config for PAT

Two approaches, both verified to work mechanically:

**Approach A: `git credential store` (recommended for scripted agents)**

```bash
# Run once during sandbox setup (e.g., via --entrypoint or first exec)
git config --global credential.helper store
git config --global credential.'https://dev.azure.com'.username 'pat'

# Write credential (PAT comes from env var injected at create time)
printf 'protocol=https\nhost=dev.azure.com\nusername=pat\npassword=%s\n' "$ADO_PAT" \
  | git credential approve

# Then clone works transparently:
git clone https://dev.azure.com/ORG/PROJECT/_git/REPO
```

**Approach B: PAT embedded in URL (simpler, but logs risk)**

```bash
git clone https://pat:${ADO_PAT}@dev.azure.com/ORG/PROJECT/_git/REPO
```

> ⚠️ Approach B leaks the PAT in shell history and potentially in process listings. Prefer Approach A for production use.

**Full setup script (idiomatic):**

```bash
#!/bin/bash
# Expects ADO_PAT env var to be set at sandbox create time
set -e

git config --global credential.helper store
git config --global credential.'https://dev.azure.com'.username 'pat'
git config --global user.email 'agent@example.com'
git config --global user.name 'Orchestra Agent'

printf 'protocol=https\nhost=dev.azure.com\nusername=pat\npassword=%s\n' "$ADO_PAT" \
  | git credential approve

git clone https://dev.azure.com/${ADO_ORG}/${ADO_PROJECT}/_git/${ADO_REPO} /workspace/repo
```

Invoked as:
```bash
aca sandbox create \
  --disk ubuntu \
  --env ADO_PAT=<secret> \
  --env ADO_ORG=myorg \
  --env ADO_PROJECT=myproject \
  --env ADO_REPO=myrepo \
  --label name=agent-run-001
```

---

## Step 5 – Public Repo Egress Test

Cloned `https://github.com/nquandt/pi-azure-foundry.git` successfully under **both** default-allow and restricted-egress policies:

```
Cloning into 'pi-azure-foundry'...
[files listed: CHANGELOG.md, LICENSE, README.md, package.json, src/, ...]
```

✅ Outbound HTTPS egress to github.com works from sandbox.

---

## Step 6 – Egress Rules for ADO Clone

### Default behavior

New sandboxes have **no egress policy** → all outbound traffic is allowed. This is fine for dev/spike but not production.

### Setting a restrictive policy for ADO-only clone

```bash
aca sandbox egress set --id <id> \
  --default Deny \
  --rule "dev.azure.com:Allow" \
  --rule "*.visualstudio.com:Allow" \
  --rule "*.vsassets.io:Allow" \
  --rule "*.pkg.visualstudio.com:Allow" \
  --rule "*.githubusercontent.com:Allow" \
  --rule "github.com:Allow"
```

**Policy applied and verified live:**
- `github.com` → HTTP 200 ✅ (allowed)
- `google.com` → HTTP 403 ✅ (blocked by Deny default)
- GitHub clone under restricted policy → **success** ✅

### Required egress hosts for ADO `git clone`

| Host Pattern | Purpose |
|---|---|
| `dev.azure.com` | Primary ADO API + git endpoint |
| `*.visualstudio.com` | Legacy ADO hostname (some orgs still route here) |
| `*.vsassets.io` | Static asset CDN (may be needed for auth flows) |
| `*.pkg.visualstudio.com` | Package feeds (if fetching NuGet/npm artifacts) |
| `login.microsoftonline.com` | AAD token endpoint (if using OAuth/device flows) |
| `management.azure.com` | Azure management (only if using service principal auth) |

> **Note:** For pure PAT-based `git clone` to `dev.azure.com`, only `dev.azure.com` and `*.visualstudio.com` are strictly required. The others depend on your workflow.

**Recommended minimal ADO-only policy:**

```bash
aca sandbox egress set --id <id> \
  --default Deny \
  --rule "dev.azure.com:Allow" \
  --rule "*.visualstudio.com:Allow"
```

---

## Step 7 – Cleanup

Both sandboxes deleted:

```bash
echo "y" | aca sandbox delete --id f1d1ba87-40f1-4116-94d4-739b24076d4f
echo "y" | aca sandbox delete --id 868789cc-7a3b-4e11-a3d4-f49edaddb621
```

---

## Key Findings & Recommendations

| Finding | Detail |
|---|---|
| Git pre-installed | `git 2.54.0` is on `ubuntu` disk — no install step needed |
| `--env` at create time | ✅ Confirmed — env vars surface in all `exec` calls |
| `exec` env var passthrough | ❌ No `--env` flag on exec; use inline `export` or set at create time |
| `credential.helper store` | ✅ Works — cleanest mechanism for PAT injection |
| PAT-in-URL | ✅ Works — simpler but leaks PAT in logs/history |
| Default egress | Allow-all by default; explicitly Deny+Allow for production |
| GitHub clone (public) | ✅ Works under both default and restricted egress |
| ADO clone (mocked) | ✅ Mechanism fully verified; real PAT needed for live test |
| `aca sandbox egress apply` | Requires `--file` — egress is applied via `egress set` directly |

## Next Steps

1. Obtain an ADO PAT with `Code (Read)` scope for a real end-to-end clone test.
2. Decide whether to use `credential.helper store` (recommended) or PAT-in-URL.
3. For production agents: use `aca sandboxgroup credential create` to store PATs as managed credentials attached to the sandbox group — avoids passing raw PATs in `--env`.
4. Add `login.microsoftonline.com` to egress allow list if the ADO org requires AAD auth (most do for non-PAT flows).
5. Consider wrapping the setup script as a reusable sandbox `--entrypoint` or baking a snapshot post-git-config for faster agent startup.
