# OpenSpec: Access Control — tenants, principals, agent identities, and governance

**Status:** Phases 1–6 implemented (2026-07-31); phases 7–8 not started
**Owner:** Orchestra API / Data
**Date:** 2026-07-29 (rev. 6 — phase 6 shipped: endpoint authorization and session sharing, verified end to end against a live API; see ADR-18)

| Phase | State |
|---|---|
| 1 — tenancy + identity plumbing | **done** |
| 2 — baseline schema | **done** |
| 3 — actor columns + audit log | **done** |
| 4 — agent identities and governance | **done** |
| 5 — `AccessScope` through the data layer | **done** (2026-07-31) |
| 6 — endpoint authorization + session sharing | **done** (2026-07-31) |
| 7 — hosting (dedicated + shared) | not started |
| 8 — web + CLI surfaces | CLI half **done** with phase 6; web half not started |

Implementation handoffs: [HANDOFF-access-control.md](../../handoffs/HANDOFF-access-control.md) (plan of record for 7–8) ·
[HANDOFF-access-control-phase5.md](../../handoffs/archive/HANDOFF-access-control-phase5.md) ·
[HANDOFF-access-control-phase6.md](../../handoffs/archive/HANDOFF-access-control-phase6.md) ·
[HANDOFF-access-control-phase7.md](../../handoffs/HANDOFF-access-control-phase7.md) (**current**)

The acceptance-criteria walkthrough under "Access" below is executable:
[`scripts/verify-access-control-phase6.sh`](../../scripts/verify-access-control-phase6.sh).

## Summary

Orchestra has authentication but no authorization: a single `RequireAuthenticatedUser()` fallback policy is the entire access model, and every authenticated tenant member can read and steer every project, job, task, and session in the deployment. Worker sandboxes share one machine credential with unlimited API access and no spend cap, so nothing in the system can answer "may this agent open a PR?" or "has this agent spent its budget?"

This spec introduces the missing layer, designed for where Orchestra is going — a **software factory** where agents outnumber humans, run unattended, and the failure that hurts is blast radius rather than nosiness:

- **Tenants** as the isolation boundary, with the *same code* running a shared multi-tenant host and a tenant-locked dedicated deployment for enterprises that require it.
- **Principals** — one table for humans and agents, so both flow through identical authorization code.
- **Teams** as the unit of human access inside a tenant; projects belong to a team, jobs and tasks inherit.
- **Agent identities** declared in the repo alongside agent definitions, with default-deny capabilities and spend caps.
- **Structured actor provenance** replacing the `CreatedBy` string convention.
- **An audit log** of authority changes, because in a factory you need to know what an agent was allowed to do *at the time*, not what it is allowed to do today.

Enforcement lives in the data layer: every repository call takes a required access scope, so unauthorized rows are unreachable by construction rather than by remembering a check at each endpoint.

## Problem

### Nothing is scoped to anyone

`AddOrchestraAuth()` (`Setup/AuthSetupExtensions.cs`) validates the Entra JWT and sets a global fallback policy. That is all. `HttpContext.User` is never read anywhere in the codebase — no `ICurrentUser`, no claims parsing, no named policy, no `[Authorize]` attribute, no role. `security.md` stated the consequence plainly: any valid member of the configured tenant can use the platform.

No migration defines a `Users`, `Teams`, `Memberships`, or `Shares` table. `Projects`, `Repos`, and `JobEvents` carry no owner column at all. Every list endpoint returns the whole table:

```csharp
// SessionEndpoints.cs — returns every remote session in the deployment
var list = await jobs.ListOrderedAsync(includeArchived: false);
return list.Where(JobSessionKinds.IsRemote).Select(s => new SessionResponse(s));
```

Detail lookups resolve by id alone, so a 404 means "no such row", never "not yours".

### Sessions are the sharpest human-facing edge

A session is a `Jobs` row with `SessionKind='remote'`. Any authenticated user can `GET /api/sessions/{id}/event-log` and read another person's full agent transcript — prompts, file contents, tool output — then subscribe to its SSE stream and `POST /api/sessions/{id}/follow-up` to inject a turn into a running agent on someone else's branch. The attach flow in [session-attach.md](session-attach.md) is, in effect, universal implicit sharing.

`security.md`'s threat model claimed *"Orchestrator enforces `userId` ownership on all job operations"*. That was aspirational; nothing implements it.

### Agents are ungoverned — the factory-scale problem

Worker sandboxes authenticate with the shared `Orchestra.Worker` app-role token minted from the API's managed identity. It carries no user claim, is identical for every job, grants the full API surface, and is bounded by nothing — no capability list, no spend cap, no binding to the job it was issued for. A sandbox that asserts a different `ORCA_JOB_ID` is indistinguishable from one that does not.

[agent-definitions.md](agent-definitions.md) deferred tool restriction as a non-goal, and [roles.md](../roles.md)'s `Role.allowedActions` is documented but unimplemented, so no layer anywhere can constrain what an agent does. At one operator and a handful of jobs this is tolerable. At factory throughput — dozens of unattended agents with `repo.write` across every project — it is the primary risk in the system, ahead of any human-to-human access concern.

### Provenance is an unparseable string

`Jobs.CreatedBy` and `Tasks.CreatedBy` hold `"dashboard"`, `"remote-session"`, `"system:failure-loop"` (`FailureFollowUpService.cs:17`), `"system:review-loop"` (`ReviewFollowUpService.cs:19`), and `"agent:{jobId}"` — the last parsed back out by `TaskEndpoints.ParseAgentJobId` at five call sites. There is no way to ask "was this created by an agent or by the system processor?" without string sniffing, which the standing rule in [roadmap.md](../roadmap.md) ("structured records over text parsing") forbids for exactly this class of feature.

### There is no tenancy boundary at all

The product direction is a hosted platform: a shared public offering plus dedicated deployments for enterprises whose procurement requires a hard isolation boundary. Today there is no tenant concept in the schema, and retrofitting one after the ownership columns land would mean a second full-schema migration. This is the moment to decide.

## Goals

- **Tenancy as a first-class boundary with two deployment postures.** One codebase; `shared` mode hosts many tenants, `dedicated` mode pins exactly one and rejects everything else. An enterprise gets physical isolation without a code fork, and the shared host is not a second-class path.
- **A single `Principals` table for humans and agents.** Every membership, grant, and share keys on `PrincipalId`, so an agent can be granted exactly what a user can through identical code — no parallel machine-actor path.
- **Teams as the unit of human access.** A project belongs to one owning team; cross-team access is an explicit per-project grant.
- **Agent access by grant, not containment.** A tenant-wide security-audit agent holds one tenant-scope grant instead of N project rows; a team's own agent holds a single team-scope grant. Agents are deliberately not children of the hierarchy they act on.
- **Agent identities declared in the repo, not clicked into an admin UI.** Capability and grant changes arrive as reviewable diffs — the governance gate a factory actually needs.
- **Governance before convenience.** Default-deny capabilities, spend and rate caps, and job-bound tokens ship *before* human sharing UX, because blast radius is the higher-severity risk.
- **Visibility defaults that match the actor.** Human sessions private; agent work team-visible, because supervising a fleet requires seeing it.
- **An audit log of authority.** Grants, capability changes, and budget overrides are append-only records.
- **Unauthorized rows unreachable by construction.** Scoping predicates live in the repositories, not the endpoints.

## Non-goals

- **Data migration or backfill.** All existing rows are single-operator test data; the database is dropped and recreated. See [Schema delivery](#schema-delivery).
- **In-sandbox tool gating.** Restricting the harness tool surface (bash/write/edit) per agent stays deferred, consistent with [agent-definitions.md](agent-definitions.md). The sandbox is untrusted by design and egress-denied to everything but the API, so the API is the enforcement point that matters. The reviewer read-only problem keeps the diff-capture answer proposed in [roles.md](../roles.md).
- **A general ABAC policy engine.** The resource graph is small and the grant tables express the hard cases directly. Revisit if per-field or conditional rules appear.
- **Approval workflows and the task-graph state machine.** [roles.md](../roles.md) owns those; this spec only reconciles `allowedActions` with agent capabilities.
- **Cross-tenant anything.** No cross-tenant queries, sharing, search, or aggregate reporting. A tenant is a closed world by construction, which is what makes `dedicated` mode a credible isolation claim rather than a configuration flag.
- **External/anonymous sharing.** No public links, no guests outside the tenant's identity provider.
- **Support impersonation.** Helping a customer debug something they cannot reproduce eventually wants time-boxed, tenant-consented, audited impersonation. Not built here. The [control plane](#control-plane) split is what keeps it addable later without weakening anything — impersonation would mint a scoped principal inside the tenant, never widen the control plane.
- **Per-row field-level redaction.** Access is row-granular; a principal who can read a job reads all of it.
- **Fine-grained merge authority** (per-path, per-diff-size). `pr.merge` is a flat capability in v1 — see [Merge authority](#merge-authority).

## Tenancy model

### Two postures, one codebase

```
Orchestra:Tenancy:Mode      = shared | dedicated
Orchestra:Tenancy:TenantId  = <tenant id>     -- required when Mode = dedicated
```

| | `shared` | `dedicated` |
|---|---|---|
| Tenants per deployment | many | exactly one, pinned by config |
| Database | one, tenant-scoped rows | one, single tenant's rows |
| Isolation claim | logical (enforced in the data layer) | logical **and** physical — separate deployment, database, Service Bus, sandbox pool |
| Token acceptance | any registered tenant | tokens resolving to any other tenant are rejected at authentication |
| Use | public/global hosting | enterprises whose procurement requires a hard boundary |

The critical property is that **the same enforcement code runs in both**. `dedicated` is not a bypass mode: the tenant predicate is still applied on every query, and the pinned tenant is checked *in addition to* the deployment boundary, not instead of it. A logic error that would leak across tenants in `shared` mode is therefore exercised continuously by the shared host, rather than lying dormant in a path only enterprises run. Conversely, an enterprise's isolation does not depend on that code being correct.

### Tenant resolution

- `Tenants(Id, Name, Slug, IdpTenantId, Status, Mode, CreatedAt)`.
- A principal's tenant is resolved from its identity-provider claim (`tid` for Entra) and mapped via `Tenants.IdpTenantId`. It is **never** taken from a request header, path, or body — that is the single rule that makes cross-tenant access a non-possibility rather than a validation.
- In `dedicated` mode, a resolved tenant that is not the pinned one fails authentication with `401`, before any handler runs.
- A suspended tenant (`Status != active`) is denied at scope construction — one switch to stop a tenant's entire fleet, including in-flight agent tokens.

### Identity provider posture

The two deployment postures have genuinely different identity needs, and serving both from one raw provider is the trap this section exists to avoid.

- **Dedicated deployments are enterprises.** They want their own Entra or Okta, their conditional access, their MFA, their offboarding. Today's single-tenant app registration already serves this; the change is small — stop pinning the issuer, switch the registration to `AzureADMultipleOrgs`, and validate `tid` against `Tenants.IdpTenantId` rather than against a configured constant.
- **The shared host's user signs up alone.** Entra is the wrong front door for them: it excludes anyone not on M365, and even inside a large company admin consent means a developer cannot self-serve. For a tool that already operates on repositories, a social/GitHub identity is the natural one.

The resolution is a **seam, not a vendor**. Tenant and principal resolution sits behind one interface:

```csharp
public interface ITenantIdentityResolver
{
    // claims in → (tenant, principal subject) out; the only place an IdP is understood
    Task<ResolvedIdentity> ResolveAsync(ClaimsPrincipal claims, CancellationToken ct);
}
```

- `EntraTenantIdentityResolver` ships first and is the only implementation required for `dedicated`.
- **The shared host uses WorkOS AuthKit** (phase 7). The reasoning is that Orchestra already owns its own tenancy model — `Tenants`, `Teams`, `Principals` are first-class tables here — so what is needed from a broker is *authentication plus enterprise SSO federation*, not an organization model. Clerk and Auth0 both offer richer org primitives, which in this design is a liability rather than a feature: it means two sources of truth for tenancy and a sync to keep them agreeing. WorkOS is the option whose centre of gravity is SSO federation (an enterprise connects its own Entra or Okta to the shared tier) with AuthKit covering self-serve signup, and whose org model is thin enough to ignore.
- **The Entra-direct path is retained permanently.** A sovereign or air-gapped deployment will refuse an external authentication dependency, and that must not be a deal lost to a vendor choice.

Because Orchestra owns tenancy, `Tenants.IdpTenantId` is **nullable** and resolution runs in two steps:

1. If the token carries a provider organization/tenant claim that matches a `Tenants.IdpTenantId`, that is the tenant. This covers Entra `tid` in `dedicated` and any SSO-federated enterprise on the shared host.
2. Otherwise the subject's tenant comes from Orchestra's own membership — the tenant whose invite the user accepted. This covers self-serve signup, where the identity provider has no opinion about which tenant a person belongs to.

Neither path reads a tenant from the request, so the invariant holds in both. Building the seam costs an afternoon in phase 1 and a rewrite in phase 7.

### Control plane

Tenant lifecycle is **provisioning, not administration**. There is deliberately no human platform-administrator role, and the security property that buys is worth protecting explicitly: no principal anywhere can read across tenants, so "can your staff see our data?" answers *there is no account that can* rather than *we have a policy about that*.

- Tenant create, delete, cap assignment, and quota allocation are **control-plane operations** performed by the infrastructure identity (Bicep/Terraform via CI workload-identity federation, OIDC — never a user token). Tenant existence is therefore declarative and reviewable, the same property that makes agent identities safe.
- The control-plane principal is **not a `Principals` row in any tenant**, and `AccessScope` cannot be constructed for it. It reaches a separate endpoint surface and **cannot read a job, session, transcript, task, or tenant audit row**. This is enforced structurally, not by policy — otherwise the deploy credential quietly becomes the cross-tenant super-identity the whole isolation story cannot have.
- **Suspension is reserved for non-payment and abuse — not for spending.** A tenant that blows its budget or TPM allowance is already refused with `429` at job creation, which is self-limiting and needs no heavier action; suspending for that would be punishing a customer for a control working correctly. Billing failure suspends automatically after a 7-day notified grace period (read-only: existing data readable, no new jobs), and hard-deletes after 30 further days. Abuse is a deliberate control-plane break-glass action — rare, manual, audited. Because caps already handle the 3am runaway case, no fast automated path is needed for it, and the absence of one does not push anyone toward running SQL against production.
- In `dedicated` mode this collapses to nothing: one tenant, seeded at deploy, no cross-tenant control plane present in the deployment at all. Same mechanism, degenerate case — and a clean thing to be able to state to an enterprise.

### Tenant in the data path

`TenantId` is NOT NULL on `Principals`, `Teams`, `Projects`, `Repos`, `Jobs`, `Tasks`, and `JobEvents`, and is the **leading column of every scoping predicate and every composite index**. It is denormalized deliberately: no scoping query may need a join to determine tenancy, including on the SSE hot path.

## Data model

### Principals

```
Principals(Id PK, TenantId, Kind, DisplayName, Enabled, CreatedAt)
    Kind ∈ user | agent | system

Users(PrincipalId PK/FK, TenantId, IdpSubject, Email, LastSeenAt)
    UNIQUE(TenantId, IdpSubject)
AgentIdentities(PrincipalId PK/FK, TenantId, Slug, OwnerTeamId NULL, Source, SourceRef,
                CapabilitiesJson, Enabled)
    Source ∈ declared | managed
    UNIQUE(TenantId, Slug)
```

`Users.IdpSubject` is the `oid` claim for Entra; rows are just-in-time provisioned on first authenticated request.

`Users` carries its own `TenantId` and the subject is unique **per tenant**, not globally. An earlier draft wrote `IdpSubject UNIQUE` with no tenant column on `Users`, which would have prevented the same person existing in two tenants — the exact un-multi-tenantable trap this document warns about two sections later. The same reasoning applies to `AgentIdentities.Slug`. `AgentIdentities.OwnerTeamId` is nullable — **null means tenant-owned**, which is how a security-audit agent spanning every project is expressed without belonging to any team.

The unification is the point: because grants key on `PrincipalId` rather than `UserId`, the query that decides whether a person may read a project is the same query that decides it for an agent.

### Teams and projects

```
Teams(Id PK, TenantId, Name, Slug, CreatedAt)                UNIQUE(TenantId, Slug)
TeamMembers(TeamId, PrincipalId, Role, CreatedAt)            PK(TeamId, PrincipalId)
    Role ∈ owner | admin | member

Projects  += TenantId NOT NULL, TeamId NOT NULL, Visibility, CreatedByPrincipalId
    Visibility ∈ team | private
ProjectGrants(ProjectId, PrincipalId, Role, GrantedByPrincipalId, CreatedAt)
    PK(ProjectId, PrincipalId)
    Role ∈ admin | member | viewer
```

Slug uniqueness is scoped to the tenant, never global — an assumption worth stating because global uniqueness is the usual way a system quietly becomes un-multi-tenantable.

### Agent grants

```
AgentGrants(Id PK, TenantId, AgentPrincipalId, ScopeType, ScopeId NULL, Role,
            GrantedByPrincipalId, CreatedAt)
    ScopeType ∈ tenant | team | project
    Role      ∈ admin | member | viewer
```

`ScopeId` is null for `tenant`. This table makes the motivating cases one mechanism:

| Case | Rows |
|------|------|
| Tenant-wide security-audit agent, read-only | one `(tenant, null, viewer)` |
| A team's own release agent | one `(team, <teamId>, member)` |
| Vendor agent pinned to one project | one `(project, <projectId>, member)` |

An agent's effective project set is the union of its grants. A tenant-scope grant covers projects created *after* it was issued, which is the property that keeps cross-cutting agents maintainable at factory scale.

**`tenant`-scope grants are restricted to `viewer` in v1.** A write-capable agent with automatic reach into every project — including projects that do not exist yet — is the single largest blast radius the system can produce, and it is created by one row. An agent that genuinely needs to write broadly enumerates team-scope grants instead: more rows, but each one is a decision someone made about a specific team. Revisit with evidence that the enumeration is actually painful, not in anticipation of it.

### Sessions and job visibility

```
Jobs += Visibility
    Visibility ∈ private | project | team
SessionShares(JobId, PrincipalId, Role, GrantedByPrincipalId, CreatedAt)
    PK(JobId, PrincipalId)
    Role ∈ viewer | collaborator
```

**Defaults key on the actor, not the row type** — this is the correction that matters for a factory:

| Row | Default `Visibility` | Why |
|-----|---------------------|-----|
| Human remote session (`SessionKind='remote'`, `ActorType='user'`) | `private` | It is a person's working transcript — prompts, scratch code, half-formed thinking |
| Agent job (`ActorType='agent'`) | `team` | Supervising a fleet requires seeing it; a private-by-default agent transcript is an observability regression |
| System-triggered job (`ActorType='system'`) | `team` | Platform automation is team-operational context |

Because a session is just a `Jobs` row, a single blanket default would have been wrong for one of the two cases. Creators may narrow or widen their own rows within what their project role allows.

**A share conveys transcript access, never project access — and `collaborator` requires the grantee to already hold project read.** The asymmetry is deliberate. A `viewer` share is narrow and safe: sharing a transcript should not silently widen someone's reach to the whole project, which the sharer is usually not thinking about. But a `collaborator` *steers the agent*, and an agent acts on the project with its own authority — so without this precondition, someone who cannot read a repository could direct an agent to read it for them. The check is enforced both when the share is granted and when it is used, because project access can be revoked after the share is issued.

### Ownership columns on existing tables

| Table | Added |
|-------|-------|
| `Projects` | `TenantId`, `TeamId`, `Visibility`, `CreatedByPrincipalId` |
| `Jobs` | `TenantId`, `TeamId`, `Visibility`, actor columns |
| `Tasks` | `TenantId`, `TeamId`, actor columns |
| `JobEvents` | `TenantId`, `TeamId` |
| `Repos` | `TenantId`, `TeamId` |

### Actor / provenance columns

`Jobs` and `Tasks` gain four columns, replacing `CreatedBy`:

| Column | Meaning |
|--------|---------|
| `ActorType` | `user` \| `agent` \| `system` |
| `ActorId` | user principal id, agent principal id, or the system component name (`review-loop`, `failure-loop`) |
| `TriggeredByJobId` | the job whose agent produced this row — replaces parsing `"agent:{jobId}"` |
| `Origin` | `dashboard` \| `cli` \| `api` \| `processor` \| `agent` |

Mapping from today's strings:

| Today | ActorType | ActorId | Origin |
|-------|-----------|---------|--------|
| `"dashboard"` | `user` | the signed-in principal | `dashboard` |
| `"remote-session"` | `user` | the session creator | `cli` or `dashboard` |
| `"system:review-loop"` | `system` | `review-loop` | `processor` |
| `"system:failure-loop"` | `system` | `failure-loop` | `processor` |
| `"agent:{jobId}"` | `agent` | the agent identity principal | `agent`, with `TriggeredByJobId = {jobId}` |

Work deployed by the platform's own automation — the review and failure loops — is `ActorType='system'` with the component named in `ActorId`, now distinguishable from work an agent chose to create mid-job (`ActorType='agent'` with the originating job in `TriggeredByJobId`). Today both collapse into one string column.

### Audit log

```
AuditEvents(Id PK, TenantId, OccurredAt, ActorType, ActorId, Action,
            SubjectType, SubjectId, BeforeJson, AfterJson, Origin)
```

Append-only; no update or delete path in any repository. Records **authority changes**, not work — work provenance is already covered by the actor columns above. Minimum set:

- team membership added/removed/role-changed
- project grant and agent grant issued/revoked
- agent identity created, capabilities changed, enabled/disabled
- spend limit created/changed, and every cap breach (whether refused or overridden)
- session visibility change and session share issued/revoked
- PR merge performed by a non-human principal
- tenant status change

The factory rationale: when an agent does something surprising six weeks from now, the question is what it was permitted to do *at the time*. Current-state grant tables cannot answer that; this table can. It is also the artifact an enterprise's security review will ask for.

Control-plane actions go to a **separate** table:

```
PlatformAuditEvents(Id PK, OccurredAt, ActorRef, Action, TenantId NULL,
                    BeforeJson, AfterJson)
```

Two reasons it is not the same table. Tenant *creation* has no tenant to scope to, so the tenant-scoped schema cannot express it. And control-plane records must not be reachable through `GET /api/audit` — a tenant should neither be able to alter or hide platform actions taken on it, nor have platform operations leak into its customer-visible log. The access rules differ enough that sharing one table is how they eventually get confused.

## Identity resolution

- `ICurrentPrincipal` (scoped, `Orchestra.Api`) resolves tenant from the IdP tenant claim, then principal from the subject claim.
- A JIT provisioning filter upserts `Principals` + `Users` on first sight of an unseen subject within a known tenant, and refreshes `LastSeenAt`. A user with no team membership can call `/api/me` and nothing else.
- `Principals.Enabled = 0` or a non-active tenant is a hard deny at scope construction, before any query runs — one kill switch covering a departed employee, a misbehaving agent, and a suspended customer.

## Agent identities — declarative

Agent identities are **declared in the repo and reconciled**, not created through an admin UI. This extends the discovery model [agent-definitions.md](agent-definitions.md) already established for `.orchestra/agents/*.md`:

```markdown
---
id: security-auditor
name: Security Auditor
model: gpt-5-high
identity:
  scope: tenant          # tenant | team | project
  role: viewer
  capabilities: [task.create, pr.comment]
  limits:
    periodDays: 7
    limitUsd: 25
    maxJobsPerDay: 40
---

You are a security-focused reviewer. …
```

- Reconciliation runs on repo sync: declared identities are upserted as `Source='declared'` with `SourceRef` naming the file and commit; identities that disappear from the repo are **disabled, never deleted** (their audit trail and job history must survive).

**Where a declaration may live is determined by its scope** — this is what prevents authority sprawl mechanically rather than by review discipline:

| Declared scope | Must live in | Why |
|---|---|---|
| `project` | the target repo itself | The natural review locus: the people who own the code decide what may touch it |
| `team`, `tenant` | the tenant's central config repo | A repo must not be able to declare authority beyond itself |

A `team`- or `tenant`-scope declaration found in a target repo is **ignored with a warning**, never honoured. The central config repo's reviewers are, by construction, the tenant admins — so the "tenant-scope requires admin approval" rule is enforced by branch protection on that repo rather than by a separate approval workflow in the product. `POST /api/agents/{id}/approve` remains for the `managed` path.
- `Source='managed'` remains for identities created through the API, which is the escape hatch for anything not repo-backed.

Widening an agent's authority is therefore a pull request someone reviews, and "which agents can touch this repo, and with what" is a diffable fact rather than database state nobody remembers changing. This is the single highest-leverage governance property in the spec for factory operation.

## Agent tokens

The shared `Orchestra.Worker` app-role token is retired. At sandbox provision time, `AcaSandboxService` requests a **short-lived job-bound token** from the API whose subject is the agent identity's principal and whose claims pin:

- `tenant_id` and `job_id`
- `caps` — the resolved capability set (identity capabilities ∩ the task role's `allowedActions`)
- a lifetime bounded by the job's maximum duration, refreshable while the job is running

The persistent identity supplies governance and audit continuity; the per-job token supplies binding and blast radius. This closes the hole where a sandbox could assert any `ORCA_JOB_ID` — the job id is signed, not asserted.

### Renewal

Short token lifetimes collide with [session-attach.md](session-attach.md)'s detached sessions, which idle for hours with no client attached to request anything. Resolution:

- TTL is **1 hour**. The worker self-renews via `POST /api/jobs/{id}/token`, presenting its current unexpired token — it already runs an idle-timeout loop, so renewal hangs off that rather than needing new machinery.
- Renewal is refused once the job reaches a terminal state or passes its idle deadline. A token that actually expires means the session was already dead by the reaper's own rules, and the sandbox is torn down rather than resurrected.
- **Renewal re-resolves capabilities from the current identity.** Revoking an agent's capability or disabling its identity therefore takes effect within one TTL on every running job, without a revocation list. That makes the short TTL a feature rather than a tax — it is the revocation mechanism.

Human user tokens and the API's own managed-identity paths are unchanged; this replaces only the worker credential.

### Signing key

Job tokens are HS256, signed with a symmetric key held in Key Vault as `job-token-signing-key` and read into configuration as `Orchestra:JobToken:SigningKey`. A symmetric key is sufficient because both minting and validation happen inside Orchestra's own trust boundary — the API mints, the API validates — so there is no third party needing a public key and no key distribution to stand up.

Three operational properties follow, and all three are load-bearing:

- **The key is created once and never rotated as a side effect of deploying.** Rotation invalidates every unexpired agent token simultaneously: running jobs lose API access mid-flight and *cannot recover*, because renewal requires presenting a currently-valid token. `deploy.sh` therefore generates the secret only when absent. Rotating deliberately means accepting that running jobs lose their credentials, so it belongs in a quiet window.
- **A deployed environment without the key fails to start.** The alternative is worse than a crash: the API would come up healthy and hand every sandbox no credential, so agents would fail with scattered authorization errors far from the cause. Local development warns instead and runs without agent tokens.
- **Auth wiring must be configured after Key Vault is loaded.** The key is a vault secret read eagerly when the token validation scheme is built, so registering authentication before the vault provider would make every deployed environment believe it had no key — silently, since that is also the valid local-development state.

## Governance

### Capabilities

Named, default-deny, stored on the agent identity and carried in the minted token:

```
task.create   task.approve   task.reject
job.start     session.start
pr.open       pr.comment     pr.merge
repo.write    credential.read
```

An identity lists what it holds; anything absent is denied. Capability checks are endpoint-level (they concern verbs, not rows) and compose with the row-level access scope: an agent needs both `pr.open` *and* read access to the project.

### Merge authority

`pr.merge` is the capability that actually gates factory autonomy — everything else is recoverable, a bad merge is not. It ships as a flat grant in v1, but should be treated as **provisional**: the real question is per-project, per-path, and per-diff-size ("this agent may land dependency bumps under `/deps` but not touch `/infra`"). The v1 shape must not calcify — keep merge authority evaluated through a single call site so a richer policy can replace the boolean without touching every endpoint. Every non-human merge is audited (see [Audit log](#audit-log)).

### Spend and rate caps

```
SpendLimits(Id PK, TenantId, SubjectType, SubjectId, PeriodDays, LimitUsd,
            MaxJobsPerDay, MaxConcurrentJobs, MaxTokensPerMinute)
    SubjectType ∈ principal | team | tenant
```

Enforced at job and session creation, before a sandbox is provisioned. Rolling spend is a `SUM(CostUsd)` over `Jobs` filtered by actor and window, using the usage columns already added by `014_job_usage.sql` (`InputTokens`, `OutputTokens`, `CacheReadTokens`, `CacheWriteTokens`, `CostUsd`) and priced via `ModelPricing.cs`. Exceeding a limit fails the create with `429` naming the limit hit and its reset time, and writes an audit event.

**The budget check subtracts in-flight commitment, not just recorded spend.** `CostUsd` is written at job completion, so a naive `SUM(CostUsd) < LimitUsd` check lets N concurrent jobs each pass and collectively overshoot by N×. The check is therefore:

```
remaining = LimitUsd - SUM(CostUsd over window) - (activeJobs × EstimatedJobCostUsd)
```

where `EstimatedJobCostUsd` is a configured per-model estimate. This needs no reservation table and no new lifecycle: it self-reconciles as jobs complete, and because `MaxConcurrentJobs` already bounds `activeJobs`, the worst-case overshoot is bounded and known rather than unbounded. A reservation ledger would be more precise and is not worth the machinery at this scale.

`MaxTokensPerMinute` exists because **dollars and throughput are different controls on different timescales**. A monthly budget cap does nothing about a tenant that is well within budget and still saturating the shared Foundry deployment's TPM quota right now — and on the shared host, model quota binds before sandbox quota does. See [Shared-host capacity](#shared-host-capacity).

This layers onto, and does not replace, the concurrency caps in `SchedulerPolicy` ([limits-and-concurrency.md](../limits-and-concurrency.md)) — those are throughput controls, these are budget and rate controls.

## Shared-host capacity

The decisive fact: **ACA Sandboxes are hypervisor-isolated per sandbox** ([security.md](../security.md)), so cross-tenant *security* at the compute layer is provided by the platform. Shared-tier topology is therefore purely a capacity, fairness, and cost-attribution question — not an isolation one.

**Decision: a shared sandbox pool for the shared tier, with per-tenant caps and admission control.** Per-tenant pools are rejected for the shared host: they cost per-pool minimums and per-tenant cold start, cap how many tenants fit, and buy capacity isolation more cheaply obtained through caps — in exchange for security isolation already provided by the sandbox platform.

Three mechanisms make the shared pool safe:

1. **Per-tenant concurrency caps in `SchedulerPolicy`.** The scheduler today enforces global and per-project active-job ceilings (ADR-15); the global ceiling is precisely what a single tenant can currently consume. A tenant ceiling closes that. The existing at-cap behaviour — re-enqueue with a Service Bus scheduled delay rather than blocking the queue head — already prevents a saturated tenant from stalling others, so no new fairness machinery is required.
2. **Admission control, not just runtime capping.** The sum of provisioned tenant caps is tracked against subscription and Foundry quota with a deliberate oversubscription ratio. Runtime caps alone are insufficient: a tenant under its own cap can still fail another tenant's provision once the *subscription* quota is exhausted. Onboarding a tenant whose cap would breach the configured ratio is refused or requires explicit operator override, and either outcome is audited.
3. **TPM caps and Foundry headroom alarms**, per `MaxTokensPerMinute` above.

The oversubscription ratio is the number that quietly determines how many tenants a shared deployment holds, which makes it a **pricing input, not only an ops setting**.

**Launch at 1.0 — no oversubscription** — and do not revisit before 30 days of measured p95 concurrent utilization. This is only affordable because the self-serve tier's default caps are deliberately small, which is the right way to make the honest ratio workable:

| Free-tier default | Value |
|---|---|
| `MaxConcurrentJobs` | 2 |
| `MaxJobsPerDay` | 20 |
| `LimitUsd` / 30 days | 10 |
| `MaxTokensPerMinute` | a low single-digit percentage of the Foundry deployment's quota |

Loosening the ratio later is a reversible config change backed by data. Launching optimistically and discovering the number under load is not.

This gives an isolation ladder that matches a pricing ladder, each rung a real cost difference rather than an artificial gate:

| Tier | Compute | Quota exposure |
|------|---------|----------------|
| Self-serve | shared pool, tenant caps | shared subscription + Foundry quota |
| Paid | dedicated sandbox pool within the shared deployment | reserved capacity slice |
| Enterprise | `dedicated` deployment | own subscription, database, Service Bus, Foundry |

## Permission rules

Every rule below is implicitly `AND TenantId = <scope tenant>`; cross-tenant reads are not expressible.

| Resource | Readable when |
|----------|---------------|
| Team | caller is a `TeamMembers` row |
| Project | project is `team`-visible and caller is a member of its owning team, **or** caller holds a `ProjectGrants` row, **or** caller is an agent holding a covering `AgentGrants` scope |
| Job / Task / JobEvent | caller can read the owning project, **and** passes the job's `Visibility` test |
| Job logs (`/api/jobs/{id}/logs`) | same rule as the job itself — logs are transcript-equivalent and must not be a side channel around session privacy |
| Repo | caller is a member of the owning team, or can read a project the repo is linked to via `ProjectRepos` |
| Session (`SessionKind='remote'`) | caller is the creating principal, **or** a `SessionShares` row exists, **or** `Visibility` is widened and the caller passes that test. A share conveys transcript access only — it never grants project access |
| Credential | team `owner`/`admin` only; never readable by an agent principal |
| Audit events | tenant admin, or team `owner`/`admin` for events scoped to their team |
| `GET /api/auth/config`, `GET /api/health` | unchanged — anonymous, no principal required |

Write rules:

| Action | Requires |
|--------|----------|
| Create/update project | team `owner`/`admin`, or project `admin` grant |
| Create job / task in a project | project `member` or better |
| Steer a session (`POST /follow-up`, `POST /pr`, `DELETE /api/sessions/{id}`) | session creator, or a `collaborator` share **and** current project read access |
| Change session visibility, grant a share | session creator only |
| Manage team membership | team `owner`/`admin` |
| Approve a `tenant`-scope agent declaration | tenant admin |
| Create/modify `managed` agent identities and grants | team `owner`/`admin` for team-owned; tenant admin for tenant-owned |
| Create / delete a tenant, set its caps | [control plane](#control-plane) only — infrastructure identity via OIDC, never a user token |
| Suspend a tenant | automatic on billing failure after grace; control-plane break-glass for abuse. Cap breach refuses with `429`, never suspends. No in-tenant principal can suspend any tenant |

A read-only session share watches the transcript and never injects a turn — that separation is why `viewer` and `collaborator` are distinct rather than a boolean.

## Enforcement

Authorization is a required parameter, not ambient state, because `Orchestra.Processor` and the worker path use the same Dapper repositories with no `HttpContext`:

```csharp
public sealed record AccessScope
{
    public string TenantId { get; }                    // non-nullable, always
    public AccessScopeKind Kind { get; }               // Principal | System
    public string? PrincipalId { get; }
    public IReadOnlyList<string> TeamIds { get; }
    public string? WriteTeamId { get; }                // team new rows land in
}
```

`TenantId` is non-nullable on every scope, including `System` — the Processor handles a message for a specific tenant's job, so there is no such thing as a tenant-less operation.

- **`AccessScope.System(tenantId)`** / **`SystemForTeam(tenantId, teamId)`** — the explicit, greppable bypass of *principal* checks for `JobEventProcessor`, the scheduler, and reconcilers. It never bypasses the tenant predicate. As of phase 5 the only direct call site left in the request path is agent reconciliation, which writes on the platform's behalf rather than the caller's.
- **`AccessScope.ForPrincipal(tenantId, principalId, teamIds, writeTeamId)`** — humans and agents alike. Agent scopes come from a minted job token's signed `tenant_id`.
- **`AccessScope.Of(entity)`** — the scope of an already-loaded entity. Safe because loading it required a scope for the same tenant; throws on a constructed entity so it cannot become a way to conjure a scope. See ADR-17.

Every repository read and write takes `AccessScope` as its **first parameter**. That is the enforcement mechanism: an unscoped `SELECT * FROM Jobs` does not compile, and `AccessScopeConformanceTests` asserts it by reflection so a new method cannot quietly skip it. A shared `ScopeSql` helper emits the predicate fragments — always leading with `TenantId`, matching the leading column of every composite index — so `JobRepository`, `TaskRepository`, `ProjectRepository`, `RepoRepository`, `JobEventRepository`, and `AgentIdentityRepository` share one implementation rather than hand-rolled `WHERE` clauses.

**Two repositories are deliberately unscoped**, because they are what *builds* a scope and requiring one would be circular: `PrincipalRepository` (resolves a subject to a principal) and `TenantRepository` (resolves an identifier to a tenant). Both take `tenantId` explicitly and lead with it; the difference is only that the compiler cannot enforce it, which is why they are small on purpose and named in the conformance test's exemption list.

**How background work learns its tenant.** A Service Bus message carries only an id. `ISystemScopeFactory` resolves that id to its tenant through one narrow lookup per entity type that returns *only* tenancy columns — the same reasoning that makes `PrincipalRepository.FindTenantIdBySubjectAsync` safe. Phase 7 replaces this with tenant-carrying messages; until then it is one class rather than a scattering of exceptions. Full reasoning in ADR-17.

Response conventions:

- **404** when the caller cannot read the resource — ids stay non-enumerable, and "not found" and "not yours" are indistinguishable from outside.
- **403** when the caller can read but not perform the action.
- **429** when a spend or rate cap is hit.
- SSE endpoints (`/api/jobs/{id}/events`, `/api/sessions/{id}/events`, `/api/events/stream`) authorize **before** the stream opens (a 401 mid-stream is not a thing), and the global feed filters per-event by scope.

As of phase 6 the row-level rules are predicate fragments in `ScopeSql` (`ProjectRead`, `JobRead`, `TaskRead`, `JobEventRead`, `RepoRead`) rather than per-repository `WHERE` clauses, so all six repositories inherit visibility, shares, and grants at once. **Each degenerates to the bare tenant predicate for a `System` scope** — that is what keeps `System` a bypass of principal checks and only those. The 404/403 split needs readability to be separable from the fetch, which is what the `GetByIdUncheckedAsync` methods and `SessionAuthorization` provide; the unchecked reads are tenant-scoped and must never return a row to a caller on their own.

Team membership in the SQL predicates is an `EXISTS` against `TeamMembers`, not an `IN` over `AccessScope.TeamIds`: it cannot read a stale snapshot, so a revoked membership takes effect on the next query rather than at the end of the request. `TeamIds` remains on the scope for the checks that happen outside SQL — write-team resolution, `GET /api/me`, and the endpoint role gates.

## API

```
GET    /api/me                              principal, tenant, teams, roles, capabilities

GET    /api/teams                           POST /api/teams
GET    /api/teams/{id}/members              POST/DELETE /api/teams/{id}/members

GET    /api/projects/{id}/grants            POST/DELETE /api/projects/{id}/grants

GET    /api/agents                          agent identities, declared and managed
GET    /api/agents/{id}                     PATCH/DELETE /api/agents/{id}   (managed only)
POST   /api/agents/{id}/approve             tenant admin approval of a tenant-scope declaration
GET    /api/agents/{id}/grants              POST/DELETE /api/agents/{id}/grants
GET    /api/agents/{id}/usage               rolling spend against limits

GET    /api/sessions/{id}/shares            POST/DELETE /api/sessions/{id}/shares
PATCH  /api/sessions/{id}                   { visibility: private | project | team }

GET    /api/audit                           filterable by subject, actor, action, window
```

No tenant selector appears anywhere in the API surface — tenancy comes from the token, never from a parameter. A user on several teams sees the union by default; list endpoints accept an optional `?teamId=` filter.

Per the standing rule in [roadmap.md](../roadmap.md), each endpoint ships with its `orca` subcommand: `orca team`, `orca agent identity`, `orca session share`, `orca audit`, and `orca whoami` extended with tenant, team, and capability output.

## Schema delivery

Because the database is being recreated, tenancy and ownership land natively rather than as `ALTER TABLE` bolt-ons:

1. Move `Migrations/SqlServer/001…014_*.sql` to `Migrations/SqlServer/archive/` (kept for history, no longer embedded).
2. Author a single `001_baseline.sql` with tenants, principals, teams, grants, actor columns, audit events, and ownership already in place, with `TenantId` leading every composite index.
3. DbUp journals by script name against an empty database, so this requires a new or dropped database — the chosen strategy, not a side effect.
4. Seed one tenant, one team, and the existing operator as its `owner`.

Keep the SQL portable-flavored — no exotic T-SQL — so the baseline survives the [datastore-service.md](datastore-service.md) Turso gateway direction. This does not violate the AGENTS.md forward-only migration rule; it resets the chain deliberately at the last point where all data is disposable, and retrofitting `TenantId` afterwards would cost a second full-schema migration.

## Relationship to roles.md

[roles.md](../roles.md) defines `Role.allowedActions` (`create_task`, `approve_task`, `create_pr`, …) as a task-graph concept, and [agent-definitions.md](agent-definitions.md) left open where it should live. The reconciliation:

- **Agent identity capabilities are the enforced ceiling** — durable, per-principal, checked at the API, auditable.
- **`Role.allowedActions` is per-task intent** — what this role is supposed to do in the workflow.
- **Effective permissions are the intersection**, computed when the job token is minted. A Reviewer role on an identity lacking `pr.merge` cannot merge regardless of the role; an identity holding `pr.merge` still cannot merge while running a Reviewer task.

This gives `allowedActions` a real enforcement point without duplicating the concept, and means the reviewer-read-only problem is solved by capability subtraction at the API rather than tool blocking in the sandbox.

## Requirements

**Tenancy**

1. Tenancy shall be resolved from the identity-provider tenant claim and never from a request header, path, or body.
2. All identity-provider knowledge shall sit behind a single `ITenantIdentityResolver`; no other component shall interpret provider-specific claims. An Entra implementation shall ship first, and the Entra-direct path shall be retained permanently so a sovereign or air-gapped deployment never requires an external authentication dependency.
3. The API shall support `Tenancy:Mode` of `shared` and `dedicated`; in `dedicated` mode a token resolving to any tenant other than the pinned one shall fail authentication before any handler runs.
4. The tenant predicate shall be applied by the data layer in both modes; `dedicated` mode shall not be a bypass path.
5. `TenantId` shall be NOT NULL on every tenant-owned table and shall be the leading column of every scoping predicate and composite index. Slug uniqueness shall be scoped per tenant, never global.
6. A non-active tenant or a principal with `Enabled = 0` shall be denied at access-scope construction, before any query runs.
7. Tenant lifecycle — create, delete, cap assignment — shall be a control-plane surface authenticated by the infrastructure identity via workload-identity federation, never by a user token. There shall be no human platform-administrator role.
8. The control-plane principal shall not exist as a `Principals` row in any tenant, shall not be constructible as an `AccessScope`, and shall have no route to tenant data — jobs, sessions, transcripts, tasks, or tenant audit rows.
9. Tenant suspension shall occur automatically on billing failure after a notified 7-day grace period, and otherwise only by control-plane break-glass. Cap and budget breaches shall refuse with `429` and shall never suspend. No in-tenant principal shall be able to suspend any tenant.
10. Control-plane actions shall be written to `PlatformAuditEvents` and shall never be returned by `GET /api/audit`.

**Principals and access**

11. The system shall model users and agents as rows in a single `Principals` table, and every membership, grant, and share shall key on `PrincipalId`.
12. The API shall just-in-time provision `Principals` + `Users` on first sight of an unseen subject within a known tenant.
13. Every repository read and write shall accept an `AccessScope` as its first parameter and apply its predicates in SQL, never by filtering in memory.
14. `AccessScope.System` shall bypass principal checks only, never the tenant predicate, shall be constructible only by name, and shall be used solely by the Processor, scheduler, and migrations.
15. Projects shall belong to exactly one owning team; access shall derive from team membership, an explicit project grant, or a covering agent grant.
16. Default job visibility shall be determined by `ActorType`: `private` for human sessions, `team` for agent and system work.
17. Session steering verbs shall require ownership, or a `collaborator` share **and** current project read access checked at use time; a `viewer` share shall never inject a turn. No share shall grant project access.
18. Endpoints shall return `404` for unreadable resources and `403` for readable-but-forbidden actions; SSE endpoints shall authorize before opening the stream.

**Agents and governance**

19. Agent identities shall hold grants at `tenant`, `team`, or `project` scope, such that a tenant-scope grant covers projects created after the grant was issued. `tenant`-scope grants shall be restricted to `viewer`.
20. Agent identities shall be declarable in `.orchestra/agents/*.md` and reconciled on repo sync; a declaration removed from the repo shall disable the identity, never delete it. `project`-scope declarations shall be honoured only from the target repo, and `team`/`tenant`-scope declarations only from the tenant's central config repo; a declaration in the wrong location shall be ignored with a warning.
21. Worker sandboxes shall authenticate with a short-lived token whose subject is the agent identity and whose claims pin `tenant_id`, `job_id`, and the resolved capability set; the shared `Orchestra.Worker` credential shall be retired.
22. Job tokens shall have a 1-hour TTL and shall be self-renewable by the worker via `POST /api/jobs/{id}/token` while the job is non-terminal and within its idle deadline. Renewal shall re-resolve capabilities from the current identity, so revocation takes effect within one TTL without a revocation list.
23. Agent capabilities shall be default-deny, and the effective set for a job shall be the intersection of the identity's capabilities and the task role's `allowedActions`.
24. Merge authority shall be evaluated through a single call site so the v1 flat `pr.merge` capability can be replaced by a richer policy without touching endpoints.

**Capacity and provenance**

25. Job and session creation shall be rejected with `429` when the acting principal, its team, or its tenant exceeds a configured spend, daily-job, concurrency, or tokens-per-minute limit. The spend check shall subtract in-flight commitment (`activeJobs × EstimatedJobCostUsd`) from the remaining budget, not compare recorded spend alone.
26. `SchedulerPolicy` shall enforce a per-tenant active-job ceiling alongside its existing global and per-project ceilings, using the established at-cap behaviour (re-enqueue with scheduled delay, never block the queue head).
27. The shared host shall apply admission control at tenant onboarding: the sum of provisioned tenant caps shall be checked against subscription and Foundry quota under a configured oversubscription ratio (1.0 at launch), and onboarding that breaches it shall be refused or explicitly overridden, with either outcome audited.
28. `Jobs` and `Tasks` shall record `ActorType`, `ActorId`, `TriggeredByJobId`, and `Origin`; `CreatedBy` and `TaskEndpoints.ParseAgentJobId` shall be removed.
29. Platform automation shall be recorded as `ActorType='system'` with the component name in `ActorId`, distinguishable in queries from `ActorType='agent'` work.
30. Authority changes — grants, capabilities, limits, visibility, shares, cap breaches, non-human merges, tenant status — shall be written to an append-only `AuditEvents` table with no update or delete path.
31. Each new endpoint shall ship with a corresponding `orca` subcommand.

## Acceptance criteria

**Tenancy**

- In `shared` mode, two tenants each hold a project with the same slug; neither appears in the other's list endpoints, and a direct `GET` by the other's id returns `404`.
- Forging `?tenantId=` or an `X-Tenant-Id` header changes nothing — no endpoint reads a tenant from the request.
- In `dedicated` mode, a valid token from another tenant is rejected with `401` before any handler executes.
- Suspending a tenant stops new job creation and invalidates in-flight agent tokens on their next API call.
- Swapping `ITenantIdentityResolver` for a stub that returns a fixed tenant/subject requires no change outside the resolver — no other component reads a provider-specific claim.

**Control plane**

- No user token, at any role in any tenant, can create, delete, or suspend a tenant.
- The control-plane credential can create a tenant and set its caps, and receives `404`/`401` from every tenant-data endpoint — jobs, sessions, event logs, tasks, `GET /api/audit`.
- There is no code path that constructs an `AccessScope` for the control-plane principal; attempting it fails to compile or throws by construction.
- A tenant that blows its budget is refused with `429` and stays active; only billing failure past its grace period suspends, and the suspension appears in `PlatformAuditEvents`.
- A suspended tenant's members can still read existing data and cannot create jobs or sessions.
- Tenant creation is recorded in `PlatformAuditEvents` — a table with no tenant to scope to at the time of the event — and no control-plane row is ever returned by a tenant's `GET /api/audit`.

**Capacity**

- One tenant saturating its concurrency cap does not delay another tenant's job past the scheduler's normal provision latency.
- A tenant under its dollar budget but over `MaxTokensPerMinute` is refused with `429` naming the TPM limit, not the spend limit.
- Onboarding a tenant whose cap would push the provisioned sum past the configured oversubscription ratio is refused, and the refusal (or operator override) appears in `GET /api/audit`.

**Governance (highest priority — see rollout)**

- A Reviewer-role job minted for an identity without `pr.merge` receives `403` from the merge endpoint even though the identity holds `pr.open`.
- An identity with a `$5` weekly limit and `$5` of recorded `CostUsd` in the window is refused a new job with `429` naming the limit and reset time, and an audit event is written.
- A worker token minted for `job_a` is rejected when used against `job_b`.
- A PR raising an agent's declared capabilities changes its enforced authority only after merge and reconciliation; the change appears in `GET /api/audit` with before/after.
- Deleting an agent's declaration from the repo disables it while its job history and audit trail remain queryable.
- A repo declaring a `tenant`-scope identity gets a pending identity with no authority until a tenant admin approves.

**Access**

- Two users on different teams each create a project; neither sees the other's project, jobs, tasks, or events, and a direct `GET` returns `404`.
- User A starts a remote session; teammate B gets `404` from the session, its event log, and its SSE stream, and cannot `POST /follow-up`. Shared as `viewer`, B reads and streams but gets `403` on follow-up; re-shared as `collaborator`, the follow-up succeeds.
- An agent job started in a team's project is visible to that team by default without any share.
- A tenant-wide audit agent with one `(tenant, viewer)` grant reads every project — including one created after the grant — and cannot create a job in any.

**Provenance**

- The review loop's follow-up task reads `ActorType='system'`, `ActorId='review-loop'`, `Origin='processor'`. An agent calling `orca task create` inside `job_abc` produces `ActorType='agent'`, `ActorId=<agent principal>`, `TriggeredByJobId='job_abc'`. The Task Board distinguishes them without parsing a string.

**Structural**

- Removing the `AccessScope` parameter from any repository method fails the build.
- `grep -r "AccessScope.System"` returns only Processor, scheduler, and migration call sites.
- No composite index on a tenant-owned table omits `TenantId` as its leading column.

## Rollout

Sequenced **governance-first**: the factory risk is an unattended agent's blast radius, not a colleague reading a session, and capability enforcement depends only on principals and minted tokens — not on row-level scoping. Phases 1–4 therefore deliver "no agent can exceed its authority or budget" before any human-facing access work.

1. **Tenancy + identity plumbing** — `Tenants`, `Principals`, `Users`, `ITenantIdentityResolver` (Entra implementation), `ICurrentPrincipal`, JIT provisioning, `Tenancy:Mode`, `GET /api/me`. Tenant predicate wired but every existing row belongs to the seed tenant; no behavior change. **Build the resolver seam here even though there is only one implementation** — it is an afternoon now and a rewrite in phase 7.
2. **Baseline schema** — archive `001…014`, author `001_baseline.sql`, recreate the database, seed one tenant, one team, and the operator as owner.
3. **Actor columns + audit log** — write `ActorType`/`ActorId`/`TriggeredByJobId`/`Origin`; add `AuditEvents`; delete `ParseAgentJobId` and the `SystemCreatedBy` constants; update the Task Board to read structured fields.
4. **Agent identities and governance** — declarative reconciliation from `.orchestra/agents/*.md`, `AgentIdentities`, `AgentGrants`, minted job-bound tokens, default-deny capability checks, `SpendLimits`. **This is the phase that de-risks factory operation**; everything after it is containment of a lower-severity risk.
5. **`AccessScope` threaded through all repositories** — `System` scope for Processor and scheduler first so nothing breaks, then user scopes.
6. **Endpoint authorization + session sharing** — permission rules, 404/403 conventions, actor-based visibility defaults, `SessionShares` API, SSE pre-authorization.
7. **Hosting** — split by posture, because `dedicated` is where the first paying customers are and needs none of the shared-host machinery:
   - *Dedicated:* multi-tenant Entra registration, `dedicated` mode token rejection, per-tenant infrastructure topology in Bicep ([infra.md](../infra.md)).
   - *Shared:* WorkOS AuthKit resolver behind the phase-1 seam, control-plane surface + `PlatformAuditEvents`, per-tenant `SchedulerPolicy` ceilings, TPM caps, onboarding admission control at ratio 1.0, billing-failure suspension with grace period.
8. **Web + CLI surfaces** — agent admin with spend dashboards and audit views, share dialog and visibility badge in `SessionView.tsx`, team and grant management, `orca` subcommands, regenerated `api-types.ts`.

## Resolved questions

All open questions are closed. Recorded here with their reasoning so an implementer inheriting the spec can tell a decision from an accident.

| # | Question | Decision |
|---|---------|----------|
| AQ-01 | Which broker backs shared-host signup? | **WorkOS AuthKit.** Orchestra owns its own tenancy model, so a broker's organization primitives duplicate `Tenants` and create a sync liability — the richer org models in Clerk and Auth0 are a cost here, not a feature. What is actually needed is authentication plus enterprise SSO federation, which is WorkOS's centre of gravity. `Tenants.IdpTenantId` becomes nullable, with invite-based resolution for self-serve. |
| AQ-02 | Does a `collaborator` share imply project read? | **No — and `collaborator` requires the grantee to already hold it.** A share never widens project access. But a collaborator steers an agent that acts with its own authority, so without the precondition, someone who cannot read a repo could direct an agent to read it for them. Checked at grant time and at use time. |
| AQ-03 | Reserve budget for in-flight jobs? | **No reservation ledger; subtract estimated in-flight commitment in the check.** `remaining = limit − spent − (activeJobs × EstimatedJobCostUsd)`. Naive post-hoc accounting lets N concurrent jobs each pass and overshoot N×; a ledger is more precise but not worth the machinery, and `MaxConcurrentJobs` already bounds the error. |
| AQ-04 | How do job tokens survive hours-long detached sessions? | **1-hour TTL with worker self-renewal** via `POST /api/jobs/{id}/token`, refused once terminal or past the idle deadline. Renewal re-resolves capabilities, which turns the short TTL into the revocation mechanism rather than a tax. |
| AQ-05 | Target repo or central config repo for declarations? | **Both — scope decides which.** `project` scope in the target repo (the code owners are the right reviewers); `team`/`tenant` scope only in the tenant's central config repo, so a repo cannot declare authority beyond itself. Misplaced declarations are ignored with a warning. Branch protection on the central repo *is* the tenant-admin approval gate. |
| AQ-06 | Oversubscription ratio? | **1.0 at launch**, unrevisited for 30 days of measured p95 utilization. Affordable because self-serve default caps are deliberately small (2 concurrent, 20 jobs/day, $10/30d). Loosening later is a reversible config change backed by data; launching optimistically is not. |
| AQ-07 | Restrict `tenant`-scope grants to `viewer`? | **Yes, in v1.** A write-capable agent with automatic reach into every project — including ones that do not exist yet — is the largest blast radius the system can produce, from a single row. Broad writers enumerate team grants. Revisit on evidence of real pain, not in anticipation. |
| AQ-08 | What triggers automatic suspension? | **Only billing failure**, after a notified 7-day grace (read-only), hard-delete after 30 further days. Cap and budget breaches refuse with `429` and never suspend — that control is already self-limiting, and suspending for it punishes a customer for the system working. Abuse is manual control-plane break-glass. *(This corrects the earlier framing that cap breach auto-suspends.)* |

## Related docs

- [security.md](../security.md) — Entra auth, managed identity, the `Orchestra.Worker` app role this replaces
- [roles.md](../roles.md) — `allowedActions`, reconciled above as per-task intent under the capability ceiling
- [agent-definitions.md](agent-definitions.md) — persona/model bundles the identity declaration extends
- [session-attach.md](session-attach.md) — attach/detach, the flow that currently grants everyone access to every session
- [limits-and-concurrency.md](../limits-and-concurrency.md) — throughput caps that spend limits layer onto
- [infra.md](../infra.md) — deployment topology that `dedicated` mode instantiates per tenant
- [datastore-service.md](datastore-service.md) — Turso gateway direction the baseline schema must stay portable for
- [decisions.md](../decisions.md) — ADR-16
