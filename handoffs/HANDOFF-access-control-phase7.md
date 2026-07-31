# HANDOFF — Access control, phase 7 (and what is left of 8)

**To:** whoever picks up the access-control work
**Date:** 2026-07-31
**Predecessors:** [`HANDOFF-access-control.md`](../handoffs/HANDOFF-access-control.md) — still the plan of record for 7–8 · [`HANDOFF-access-control-phase6.md`](../handoffs/archive/HANDOFF-access-control-phase6.md) — the phase-6 brief, now delivered
**Spec of record:** [`spec/openspecs/access-control.md`](../spec/openspecs/access-control.md) · **ADRs:** ADR-16 (design), ADR-17 (`AccessScope` plumbing), **ADR-18** (the phase-6 decisions) in [`spec/decisions.md`](../spec/decisions.md)
**State:** phases 1–6 complete and committed, **nothing pushed**. Phase 7 (hosting) is next; phase 8's web half is the other outstanding piece.

> Read ADR-18 before touching any read path. It explains why the row-level rules live in one helper,
> why every predicate must collapse to the tenant predicate for a `System` scope, and why the scope's
> `TeamIds` is advisory while the `TeamMembers` table is authoritative.

---

## 1. What exists now

`dotnet build Orchestra.slnx` clean. **224/224** `Orchestra.Shared.Tests` (was 204), including
Docker-backed integration tests against the real baseline. CLI 70. Web `typecheck` and `bundle` clean.
`api-types.ts` regenerated and the new paths and DTOs verified present.

| Phase | State |
|---|---|
| 1–5 | **done** — see the phase-6 handoff |
| 6 — endpoint authorization + session sharing | **done** |
| 7 — hosting | **not started** |
| 8 — web + CLI surfaces | **CLI half done**; web half not started |

### Phase 6 surface

- **`ScopeSql` row-level predicates** — `ProjectRead`, `JobRead`, `TaskRead`, `JobEventRead`,
  `RepoRead`. All six repositories compose them; none has a rule of its own.
- **`SessionAuthorization`** (`Orchestra.Api/Identity/`) — the one place session permission is decided,
  returning `None | Read | Steer | Own`.
- **New tables in use** (they were already in the baseline): `TeamMembers`, `SessionShares`,
  `ProjectGrants`, plus `Jobs.Visibility` and `Projects.Visibility`/`CreatedByPrincipalId`.
- **New repositories** — `TeamRepository`, `SessionShareRepository`, `ProjectGrantRepository`, all
  scoped and all in the conformance test's list.
- **New endpoints** — `PATCH /api/sessions/{id}`, `/api/sessions/{id}/shares` (GET/POST/DELETE),
  `/api/teams` (GET/POST), `/api/teams/{id}/members` (GET/POST/DELETE),
  `/api/projects/{id}/grants` (GET/POST/DELETE), `/api/audit`. `GET /api/me` now returns real teams
  and roles and is finally typed in the OpenAPI document.
- **New `orca` subcommands** — `orca team`, `orca session share`, `orca session visibility`,
  `orca audit`, and `orca whoami` extended with tenant, principal, teams, and roles.

### Verified end to end, not just compiled

`scripts/verify-access-control-phase6.sh` runs the spec's acceptance-criteria walkthrough against a
live API on an empty database (`Scripts applied: 1`). **26/26**, covering: private-by-default for a
human session; a teammate getting **404** from the session, its event log, its SSE stream, its
follow-up, and the list; a `viewer` share reading and streaming but **403** on follow-up; a
`collaborator` share passing authorization for the same request, and **403** again once downgraded;
creator-only visibility and share management; **401** unauthenticated; and the audit log readable by a
team owner and **403** for a plain member, with correct before/after values.

The script's header has the full setup. It takes about a minute.

---

## 2. Debts

| # | Debt | Where | Pay in | State |
|---|---|---|---|---|
| D-1 | Transitional tenancy column defaults | `001_baseline.sql` | Phase 5 | paid |
| D-2 | `DefaultTenantId` fallback | `CurrentPrincipal.cs` | **Phase 7** | outstanding |
| D-4 | `CreatedBy` dual-write | Jobs, Tasks, sandbox services | **Phase 8** | outstanding |
| D-5 | `ISystemScopeFactory` exists only because messages carry no tenant | `SystemScopeFactory.cs` | **Phase 7** | outstanding |
| **D-6** | **Local-dev header authentication** | `LocalDevAuthentication.cs`, `LocalDevAuthGate.cs` | **Phase 7** | **new** |
| **D-7** | **No tenant-admin role; audit authority is approximated by team owner/admin** | `AuditEndpoints.cs` | **Phase 7** | **new** |

**D-6** is the one to look at first, because it is a credential path. It is gated on `Development`
*and* an explicit flag, yields to any real bearer token, and a conformance test pins the gate — but it
exists because two Entra users cannot be minted offline. When phase 7 introduces the WorkOS AuthKit
resolver, the honest resolution is to delete this and drive the walkthrough through a real broker's
test users. Until then, do not relax either condition, and do not add a third caller.

**D-7** is a modelling gap the spec already names and phase 6 could not close. The permission table
says audit events are readable by "tenant admin, or team `owner`/`admin` for events scoped to their
team". There is no tenant-admin concept yet and `AuditEvents` rows carry no team, so `GET /api/audit`
currently returns the **whole tenant's** authority changes to anyone holding `owner` or `admin` in any
team. On a single-team tenant that is the intended answer; on a multi-team tenant it is wider than the
spec. Phase 7 introduces tenant roles, and closing this means both adding the tenant-admin check and
scoping audit rows to a team.

---

## 3. Things that will bite you

The predecessors' lists still apply in full. These are new.

- **A repository must never add a row-level rule of its own.** The rules live in `ScopeSql` so six
  copies cannot drift. If a new read needs a rule, extend the helper. This is not style — the drift is
  invisible until it leaks.
- **Every new read predicate must collapse to the tenant predicate for a `System` scope**, and a
  conformance test enforces it. Get this wrong and nothing throws: background work silently stops
  seeing rows it must act on, and it presents as jobs hanging for no reason.
- **`AccessScope.TeamIds` is advisory; `TeamMembers` is authoritative.** The SQL predicates run
  `EXISTS` against the table and ignore the scope's list. This is deliberate (no stale snapshot), but
  it means a scope constructed with team ids it does not really hold grants nothing — which surprised
  the phase-6 tests before it surprised anyone else. Anything checking authority *outside* SQL reads
  `TeamIds`, so the two can disagree for the length of one request.
- **`GetByIdUncheckedAsync` (Job, Project, Task, Team) skips the row-level rules.** It is tenant-scoped
  and exists only to tell 404 from 403. A row it returns must never reach a caller on the strength of
  that call alone. Grep it before adding a call site.
- **`Job.Visibility` is nullable on purpose.** A non-null default makes "unspecified" indistinguishable
  from "explicitly team", which silently disables the actor-keyed default in `JobRepository.CreateAsync`.
  That exact bug shipped into the working tree and was caught by a test, not by review.
- **The global event feed now costs a correlated `EXISTS` per row.** It is the first read whose cost
  scales with the rules rather than the rows. Fine at current volume; watch it.
- **A session created by an agent job token gets `ActorId = null`**, because `SessionEndpoints`
  attributes from `ICurrentPrincipal`, which deliberately returns null for agent tokens. Such a session
  has no owner, so nobody can change its visibility or share it — the transcript is still readable via
  team visibility. Not a leak, but it is a hole in ownership that phase 8's `CreatedBy` retirement
  (D-4) is the natural moment to close.
- **The Processor's `JobPullRequestService` captive dependency is still unfixed** and still starts fine
  for the reasons the phase-6 handoff §3 gives. Unchanged by phase 6.
- **`git-env.test.ts` still has one Windows-only failure** (backslash escaping). Pre-existing.

---

## 4. Phase 7 — what to build

Unchanged from the plan of record, with two additions from above.

- *Dedicated:* multi-tenant Entra registration, `dedicated` mode token rejection (the job-token half is
  already implemented in `AuthSetupExtensions`), per-tenant infrastructure topology in Bicep.
- *Shared:* WorkOS AuthKit resolver behind the phase-1 `ITenantIdentityResolver` seam, control-plane
  surface + `PlatformAuditEvents`, per-tenant `SchedulerPolicy` ceilings, TPM caps, onboarding
  admission control at ratio 1.0, billing-failure suspension with grace period.
- Pay **D-2** and **D-5**, and close **D-6** and **D-7** above.

The web half of phase 8 is independent and can go first if the goal is to make phases 1–6 visible:
share dialog and visibility badge in `SessionView.tsx`, team and grant management, agent admin with
spend dashboards and audit views, and 403/404 handling in `services/api.ts`. `api-types.ts` already
carries every DTO it needs.

---

## 5. Deploying — read before pushing

**Nothing is pushed. Pushing to `main` auto-deploys**, and deploying phases 1–6 still requires
dropping and recreating the cloud database, for exactly the reason [`HANDOFF.md`](../HANDOFF.md) §5 gives:
`001_baseline.sql` is a new script name, DbUp journals by script name, and every `IF OBJECT_ID(...) IS
NULL` guard would then skip the tables that need the new columns. Migration would report success and
every request would fail on a missing column.

That decision belongs to whoever owns the environment. ADR-16 §12 sanctions the reset; it is still
destructive and outward-facing.

Phase 6 adds one deployment consideration of its own: **the first principal to authenticate against a
freshly seeded tenant becomes owner of its default team.** On a real deployment that should be the
operator, so whoever runs the first authenticated request after the reset is choosing the tenant's
owner. Check it afterwards with `orca team members <teamId>`.

Everything else from phase 4 still applies: `./deploy.sh` provisions `job-token-signing-key` before
rolling either app, both apps fail fast without it, and rotating it invalidates every unexpired agent
token at once.

### Still not configured anywhere

- `Orchestra:Tenancy:CentralConfigRepoUrl` — unset means no team- or tenant-scope agent declaration is
  honoured. Safe default; **phase 7 must make it per-tenant**.
- `Orchestra:Governance:EstimatedJobCostUsd` — defaults to $0.50, deliberately conservative.
- **`SpendLimits` rows — none seeded, so no budget cap is enforced at all.** The path is live and
  tested; it has nothing to enforce. A product call.
- `Orchestra:LocalDev:AuthEnabled` — must stay unset everywhere. See D-6.

---

## 6. Working notes

- **Commit with `--no-gpg-sign`** — GPG hangs in this repo.
- Suites: `dotnet test tests/Orchestra.Shared.Tests`; `bun test` in Worker/AgentClient/Cli/Harness;
  `bun run typecheck` **and** `bun run bundle` in Web.
- Run `scripts/generate-api-types.sh` after any DTO change and **verify the fields actually appear**.
  Phase 6 found `/api/me` had been untyped since phase 1, so its shape could change without the
  contract noticing — the exact failure ADR-14 exists to prevent. Check for `.Produces<T>()` on any
  endpoint whose DTO you touch.
- `scripts/verify-access-control-phase6.sh` is the end-to-end check. Run it from an **empty** database
  or the first-user-becomes-owner assertion lies.

### On delegating this

Phase 6's three subtle bugs were all found by execution, not by reading:

1. **The visibility default never fired** — `Job.Visibility` defaulted to `"team"` in C#, so the
   actor-keyed default was dead code and every human session would have been team-visible. It compiled
   and passed every existing test.
2. **A test fixture asserted nothing** — a scope claiming team membership grants nothing, because the
   SQL consults `TeamMembers`. The "and no one else" assertions were passing vacuously until a third,
   genuinely team-less principal was introduced as the control.
3. **A freshly provisioned tenant had no owner** — JIT joined everyone as `member`, and with no
   platform administrator nobody could ever manage membership or read the audit log. Only the live
   walkthrough surfaced it.

None of these would have been caught by review, and the first two would not have been caught by the
unit tests either. If you delegate the mechanical part of phase 7, run the end-to-end check yourself.
