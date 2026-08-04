# Testing Orchestra locally

**What this is:** everything you need to bring up the full stack on one machine and check it by hand.
No Azure account, no secrets, nothing deployed.

**Why it exists:** access-control phases 1–6, the local stack, and phase 8's web half are all
committed and **unpushed**, and no human has driven any of it. This is the walkthrough that changes
that.

**Time:** ~15 minutes the first time (image builds dominate), ~3 minutes after that.

---

## 0. Prerequisites

- **Docker Desktop running.** Everything else lives in containers.
- **`bash`, `curl`, and `jq` on your PATH.** The regression script reads its expected values out of
  JSON responses, so `jq` is not optional — it now refuses to run without it rather than reporting
  failures that are not real. On Windows use **Git Bash**, and if `jq` is missing:

  ```bash
  winget install jqlang.jq     # then RESTART the shell so PATH picks it up
  jq --version                 # confirm before running the script
  ```

  A `jq` installed by WinGet lands on `PATH` only for shells started *afterwards* — an already-open
  terminal will not see it.
- ~8 GB free RAM. SQL Server and SQL Edge want ~2 GB each; if the API mysteriously reports unhealthy,
  suspect memory before anything else.
- ~10 GB free disk.
- Nothing else on ports **5013**, **1433**, **5672**, **5300**, **10000**.

You do **not** need: an Azure subscription, Entra, a Foundry key, or any `.env` file.

---

## 1. Bring it up

```bash
cd C:/repos/orchestra
docker compose down -v          # only if you have run it before — wipes the local database
./dev.sh
```

`./dev.sh` builds every image (including the `orchestra-worker` sandbox image), starts the stack, and
waits for the seed. **The first run builds the API image from scratch, which includes a full SPA
build — expect 8–12 minutes.** Later runs are seconds.

You are done when it prints the seed:

```
[dev] Seed:
    [seed] owner   principal=...
    [seed] team    seedteam0001 (owner role: owner)
    [seed] promoted ... to admin
    [seed] removed ... from the default team (team-less control case)
    [seed] seed complete
```

### Working on the UI? Don't rebuild the image

The SPA is compiled *into* the API image, so `docker compose build api` is a 2–4 minute round trip
for a one-line `.tsx` change. You never need to pay that while iterating. The compose stack already
publishes the API on host port 5013, and Vite's dev server proxies `/api` there by default:

```bash
cd src/Orchestra.Web
bun run dev              # http://localhost:5173
```

Leave the compose stack running and browse **5173** instead of 5013. Edits are live in the browser in
well under a second, with no build step. Sign-in, the API, and the database are the same ones the
compose stack is using — only the SPA is served from your working tree.

Rebuild the API image only when you change `.cs` code, or to confirm the *bundled* SPA is right
before pushing.

> **If `bun run dev` refuses to start, that is deliberate.** 5173 is *every* Vite project's default
> port, so on a machine running more than one it is routinely taken. The config sets
> `strictPort`, so a clash fails immediately instead of silently moving to 5174 — or, worse,
> leaving an unrelated app answering on the port this page told you to open. That exact confusion
> cost half an hour of this repo's time. Use `PORT=5177 bun run dev` to pick another. Note 5173 is
> also the registered Entra redirect URI (`spec/security.md`), so a different port breaks MSAL
> sign-in — irrelevant on the local stack, which uses header auth.

### The automated check (run this first)

There are two tiers. Run the fast one constantly; run the full one before you push.

```bash
bash scripts/verify-fast.sh          # ~6s — the pre-commit check
```

It runs the no-sandbox tier of both regression scripts: the access-control walkthrough, governance,
validation, and the fs error paths. Nothing in it provisions a container, which is why it is
seconds rather than minutes. It proves the API is behaving; it proves nothing about a worker
booting, cloning and answering over Service Bus.

For that — and before every push — run the full tier:

```bash
bash scripts/verify-local-stack.sh
```

**Expect `45 passed, 0 failed, 2 skipped`.** If that is green, the plumbing is fine and anything odd
you then see by hand is a UI problem, not an infrastructure one. The two skips are expected and
explained in the script's own output.

---

## 2. The people

The seed creates four fixed identities. They exist to make the rules demonstrable:

| Sign in as | Who they are | Why they exist |
|---|---|---|
| **Local Owner** | owns the default team | can read the audit log, can manage membership |
| **Local Admin** | team admin | can manage membership, but is not the session owner |
| **Local Member** | plain member | the colleague who should *not* see your private session |
| **Local Outsider** | on **no team** | the control case — nothing reaches them except an explicit share |

**Local Outsider is the important one.** Every "and nobody else can see it" claim is meaningless
without someone who genuinely has no path to the row.

---

## 3. Sign in

Open **http://localhost:5013**.

You will get an Orchestra sign-in page with four buttons. This is a **Development-only** header
identity seam standing in for Entra — the API refuses it outside Development and it is never enabled
in a deployment.

**To be two people at once**, which is the entire point: use a normal window for one person and a
**private/incognito window** for another. (Identity is stored in `localStorage`, which private windows
keep separate.)

**To switch identity in a window:** click your name in the top-right and choose **Switch identity**.
That returns you to the picker. (This used to require typing into the browser console, because the
header only rendered an identity under MSAL and showed nothing at all on the local stack.)

The menu also shows which tenant you are in and which teams you belong to with your role in each —
worth a glance when a rule does not behave the way you expect, because team membership is what most
of them turn on.

---

## 4. The walkthrough — what to actually check

This is the part worth your attention. Each step has an **expected** result; a mismatch is a bug.

### 4.1 A private session is really private

1. As **Local Owner** → **Sessions** → **New session**.
   Tick the **`fixture`** repository (the seed registers it), give it any opening message, and
   **Start session**. Leaving the repo unticked gives a chat-only session, which also works.
2. **Expect:** the session opens with a **Private** badge (a padlock) next to the status.
3. **Expect:** within ~30s the status moves `Provisioning` → `Running`, and the transcript shows a
   collapsed **worker** row. Expand it to see `Attached to session …`. That means a container was
   provisioned on your Docker daemon and the worker called back through Service Bus.
4. Copy the URL.
5. In a **private window**, sign in as **Local Outsider** and open that URL.
   **Expect:** a **"Session not found"** panel, with a hint that the id might belong to a job.
   **This wording is load-bearing.** It must not say "no permission" — telling someone they lack
   access to something confirms the thing exists. The same applies at `/jobs/<id>`, which must say
   **"Job not found"** for a job you cannot read rather than rendering a detail page of blanks.

### 4.2 Sharing

6. Back as **Local Owner**, click **Share**.
   **Expect:** a dialog with visibility, an empty "Shared with", and a person picker listing
   **Local Admin** and **Local Member** *by name and email*.
   **Expect:** it does **not** list you, and does **not** list Local Outsider (not on your team).
7. Add **Local Member** as **can view**.
   **Expect:** they appear under "Shared with".
8. In the private window, switch to **local-member** and reload that session URL.
   **Expect:** the transcript is readable, a **read-only** badge appears, and there is **no** Share,
   Create Pull Request, End session, or Add repo button.
   **Expect:** the message box is disabled and says *"Shared with you as a viewer — you can read this
   transcript but not steer it"*.
9. As Owner, change the member's role to **can steer**.
   **Expect:** after reload, the member can now type and send, the read-only badge is gone, and
   **End session** has appeared.
   **Expect:** **Share** is still absent for them. Sharing is creator-only, so a collaborator cannot
   re-share your transcript — this is the rule most likely to be broken by accident, because
   "can steer" sounds like it should cover it.
10. As Owner, **Remove** the share.
    **Expect:** the member gets "not found" again.

### 4.3 Visibility

11. As Owner, set visibility to **Team**.
    **Expect:** Local Member can read it (they are on the team) — *without* any share.
    **Expect:** Local Outsider still gets "not found".
12. Set it back to **Private**.
    **Expect:** Local Member loses it again.

### 4.4 Things that should be refused

13. The audit log. **Do not just open `/api/audit` in a browser tab** — a raw tab sends no identity
    header, so you would get `401` and learn nothing. Use curl:

    ```bash
    # Owner owns the default team, so the audit log is open to them.
    curl -s -o /dev/null -w '%{http_code}\n' -H 'X-Local-Dev-Subject: local-owner'  http://localhost:5013/api/audit   # 200
    # A plain member may not read it.
    curl -s -o /dev/null -w '%{http_code}\n' -H 'X-Local-Dev-Subject: local-member' http://localhost:5013/api/audit   # 403
    # And read it properly — your share and visibility changes should all be in here.
    curl -s -H 'X-Local-Dev-Subject: local-owner' http://localhost:5013/api/audit | jq '.[] | {action, subjectType, beforeJson, afterJson}'
    ```

14. **Expect** that at no point does a colleague see your private session in the **Sessions** list or
    the **Events** feed. The events feed is worth a look specifically: before phase 6 it was the way
    around every other rule, because it was filtered per tenant rather than per event.

### 4.5 An autonomous job

15. **Jobs** → **New job**, repo `git://git-fixture/fixture.git`, branch `main`, any prompt.
16. **Expect:** it provisions a sandbox and produces events.
    **Expect it to end in `Failed`** unless you have configured Foundry (§6) — there is no model, so
    the agent cannot complete a turn. Everything up to the model call is real.

---

## 5. What a clean run does *not* prove

Do not read a green run as "ready to deploy". The full list is the divergence register in
[`spec/openspecs/local-stack.md`](spec/openspecs/local-stack.md); the two that matter most:

- **Identity is fake.** No token validation, no real claim mapping, no `dedicated`-mode tenant
  pinning. The header seam stands in for Entra.
- **There is only one tenant.** Cross-tenant isolation — the headline claim of the whole design —
  cannot be exercised here at the endpoint layer. It is covered at the data layer by tests against a
  real database, and it needs an Azure gate to be proven end to end.

Also unproven locally: ACA sandbox isolation, Key Vault and secret rotation, git credentials, and —
importantly — **migrating a database that already has data**, which is exactly the thing that makes
deploying these commits require a reset.

---

## 6. If something breaks

```bash
docker compose ps                       # what is actually up
docker compose logs --tail=100 api      # the usual suspect
docker compose logs --tail=100 processor
docker compose logs seed                # who got created, in what order
docker logs orchestra-worker-<jobid>    # a specific sandbox
```

| Symptom | Cause |
|---|---|
| Script exits with `MISSING jq` | Install it and **restart the shell**. See prerequisites |
| Many assertions "expected X, got " (empty) | An old copy of the script without the preflight, run without `jq`. Every JSON read returns empty and the failures are not real — `git pull` and re-run |
| "Failed to initialize Orchestra" | The SPA could not read `/api/auth/config`. Is the API up? |
| Sign-in page never appears, redirects instead | `Orchestra__LocalDev__AuthEnabled` is not set on the `api` service |
| Job stuck in `Provisioning` | Docker daemon reachable? Does the API container have a docker client? `docker compose exec api docker --version` |
| Agent gets 401 on every call | `Orchestra__JobToken__SigningKey` must be **identical** on `api` and `processor` |
| Worker cannot reach `api`/`servicebus-emulator` | `Sandbox__Docker__Network` must name the compose network |
| API "unhealthy", no clear error | Usually memory — SQL Server got OOM-killed. Check `docker stats` |
| **"The sandbox did not answer in time"** in the file explorer, on a session that is plainly Running | Almost always **leaked sandboxes**, not a dropped stream. Each running worker holds a Service Bus emulator connection; past the namespace quota, `fs/request` fails with `ConnectionsQuotaExceeded` and the UI reports a generic timeout. Run `bash scripts/reap-sandboxes.sh --all --reset-bus`. Confirm with `docker ps --filter name=orchestra-worker- \| wc -l` |
| A UI change does nothing, or the page looks like a different app | Something else is on the dev port. 5173 is every Vite project's default; `strictPort` now makes a clash fail loudly, but check what you actually opened. `curl -s localhost:5013/api/health` must report `Orchestra.Api` |

Full reset:

```bash
docker compose down -v --remove-orphans
bash scripts/reap-sandboxes.sh --all
./dev.sh
```

---

## 7. Optional: a real agent turn

Everything above works without a model. To see an agent actually think, call a tool, and write into
the transcript:

```bash
cp .env.example .env
# fill in FOUNDRY_RESOURCE_ID, FOUNDRY_PROJECT_ID, FOUNDRY_API_KEY
# FOUNDRY_PROJECT_ID is often the same string as FOUNDRY_RESOURCE_ID
docker compose up -d --build api processor
```

Then re-run a job, or open a session and send it a message. A session starts idle and waits for
input — its opening prompt does not begin a turn on its own, so an empty transcript there is
expected until you say something.

Check which deployments your project actually has before assuming a model name works. The portal's
model dropdown is populated from this same list:

```bash
curl -s -H "api-key: $FOUNDRY_API_KEY"   "https://$FOUNDRY_RESOURCE_ID.services.ai.azure.com/api/projects/$FOUNDRY_PROJECT_ID/deployments?api-version=v1"   | jq -r '.value[] | select(.capabilities.chat_completion=="true") | .name'
```

**What this used to hide.** Until 2026-08-01 no agent turn had ever run on this stack, and not
because of the missing model: the worker forced AMQP-over-WebSockets, which the Service Bus emulator
does not speak, so every sandbox exited 1 within a second of starting. The regression's agent-turn
assertion is skipped for the *other* reason ("FOUNDRY_* not configured"), so the two gaps concealed
each other, and configuring a model alone would not have helped. Both are fixed. If a worker dies
instantly again, read `docker logs orchestra-worker-<jobId>` before suspecting the model.

---

## 8. When you are done

Two decisions are waiting on you, and neither is an agent's to make:

1. **Whether to push.** Pushing `main` auto-deploys, and deploying these commits **requires dropping
   and recreating the cloud database** (`HANDOFF.md` §4). That is sanctioned by ADR-16 §12 at this
   point in the project's life, but it is destructive and outward-facing.
2. **Whether CI is worth verifying.** `.github/workflows/local-stack.yml` has never run — CI triggers
   only on `pull_request`. Opening a throwaway PR would prove it without deploying anything (the
   deploy workflow's paths filter is `src/**`, and a PR does not trigger it regardless).
