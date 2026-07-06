# Files staged for removal

These files were moved here during [public-ification](../spec/TODO-public-ification.md) prep. They contain internal runbooks, live infrastructure references, or agent scratch notes that should not ship in a public GitHub repository.

Review each file, then delete this folder when you are satisfied nothing needs to be preserved privately (e.g. in a wiki or `HANDOFF.local.md` outside git).

| File | Why it was moved |
|------|------------------|
| `HANDOFF.md` | Internal agent handoff with deployment state and live URLs |
| `LOCAL_AUTH.md` | Internal auth runbook with subscription IDs and production API URL |
| `README_TASK_58f2758846b4.md` | Agent task audit scratch note (does not belong in source tree) |
| `what-if-20260704.txt` | Local `az deployment` what-if output with subscription/RG/URL literals |
| `*-20260704T200001Z.json` | Exported Container App / RBAC snapshots from live Azure (`export-infra-baseline.sh`) |

To restore locally without committing: copy back to repo root or keep as gitignored `*.local.md` files.
