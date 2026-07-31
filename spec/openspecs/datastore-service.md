# OpenSpec: Orchestra data gateway (generic, business-agnostic SQL-over-HTTP on Turso)

**Status:** 🧪 Design settled 2026-07-15 after Phase 0 spikes. Supersedes
[sql-over-http-datastore.md](./sql-over-http-datastore.md).
Design record: [spec/spikes/s09-sql-over-http-overlay.md](../spikes/s09-sql-over-http-overlay.md).
**Owner:** Orchestra data layer (`Orchestra.Data`) + a new `orchestra-db` gateway service
**Date:** 2026-07-15

## What we're building (one sentence)

A small, **business-logic-free** data gateway — "self-hosted SQL server, our own" — that exposes a
**generic transactional CRUD protocol over HTTP**; the .NET repositories keep all their domain logic and
just swap their Dapper-over-TCP calls for op-objects-over-HTTP. The gateway owns the database file and the
SQL dialect; **the engine behind it (Turso today → managed SQL later) is swappable at that layer without
any caller changing.**

## How we got here (supersedes two earlier designs)

- **`sql-over-http-datastore.md`** proposed swapping the `IDbConnection` client to a remote libSQL client
  pointed at `sqld`. **Phase 0 killed it:** the official Turso .NET binding is embedded-only (no remote
  mode); the `Nelknet.LibSQL` fallback connects to `sqld` but breaks Dapper (`GetFieldType` throws
  unconditionally). See s09 §0.
- A follow-up idea — *host the .NET repositories inside the service* — was **rejected in review**: it drags
  business logic into the DB tier and couples the service to .NET. We don't want that.

**This design keeps business logic in .NET and makes the gateway dumb and generic.** Because the gateway
holds no domain logic, its implementation language is a low-stakes, reversible choice — and we pick the
one with the best Turso story.

## Decisions

- **Gateway is generic CRUD, not domain endpoints.** It knows tables/columns/filters, not "tasks" or
  "jobs." All business logic (`TaskStatuses.Normalize`, `RootProject.Resolve`, dynamic filter building,
  status-race avoidance) stays in the .NET repositories.
- **Gateway language: TypeScript**, on **`@tursodatabase/database`** — the current Turso engine (Rust
  rewrite, SQLite-compatible, MVCC concurrent writes, async I/O). *Not* `@libsql/client`/`sqld` (that line
  is maintenance-mode), *not* the pre-1.0 .NET binding. TypeScript is already first-class here (8 bun
  workspaces); a dumb gateway there carries no domain-duplication cost.
- **Engine is swappable inside the gateway.** `@tursodatabase/database` (embedded file) → later
  `@tursodatabase/serverless` (Turso Cloud) or `@tursodatabase/sync` (local↔cloud) is a package swap; a
  jump to full managed SQL is a SQL-generator swap. Callers never notice — s09 §2.
- **Neutral protocol means no dialect port in the repos.** The gateway generates backend-appropriate SQL
  from neutral ops, so the T-SQL→SQLite dialect work the old spec dreaded lives (once) in the gateway, not
  smeared across 5 repositories.

## The query surface this must cover (grepped, real)

Across all 5 repos:
- **~95% is single-table CRUD**: equality / `IN` / `IS NULL` filters, `ORDER BY`, `LIMIT/OFFSET`,
  `COUNT(*)`.
- **Zero transactions today.** No `BeginTransaction` / `TransactionScope` anywhere; even
  `CompleteWithHandoffAsync` is a single UPDATE. The batch/transaction envelope is forward-looking seam,
  not a current dependency.
- **Two outliers:** one real `JOIN` in `RepoRepository` (`Repos ⋈ ProjectRepos`, a junction table); one
  compound-OR cursor in `JobEventRepository` (`… OR (JobId=@JobId AND Id!=@AfterId …)`).

The surface is small — which is exactly why hand-rolling a minimal gateway (vs adopting
PostgREST/Supabase/Prisma-scale tooling) is the pragmatic call.

## Protocol (generic operations + batch envelope)

```
POST /execute
{
  "op": "select",
  "table": "Jobs",
  "columns": ["*"],
  "where": { "and": [
      { "col": "Status", "in": ["Running", "Queued"] },
      { "or": [ { "col": "IsArchived", "eq": 0 }, { "col": "IsArchived", "isNull": true } ] }
  ]},
  "orderBy": [ { "col": "CreatedAt", "dir": "desc" } ],
  "limit": 100, "offset": 0
}
```
- Ops: `select` | `insert` | `update` | `delete` | `count`.
- `where` DSL: grouped `and` / `or`; leaf operators `eq` / `ne` / `in` / `isNull` (extend as needed).
  Covers the `JobEventRepository` cursor.
- **Batch / transaction envelope** (built now, unused until needed):
  `POST /execute-batch { "ops": [ ... ], "transactional": true }` — run all ops, atomically if flagged.
- **The one JOIN:** decompose client-side into two generic ops (get `RepoId`s for the project → `select
  Repos where Id in (...)`), which `RepoRepository` already half-does. Keeps the gateway 100% generic; no
  raw-SQL escape hatch (which would leak dialect back to callers).
- **Values are always bound parameters** (`?`), so the "positional-only params" of
  `@tursodatabase/database` are a non-issue and injection via values is impossible.
- **Identifiers (table/column names) cannot be parameters** → the gateway **allow-lists them against the
  known schema** before building SQL. This is the gateway's main safety responsibility.

## Architecture

```
┌──────────────┐        ┌───────────────┐
│  api (.NET)  │        │ processor(.NET)│
│ repositories │        │ repositories   │   business logic UNCHANGED; each repo now builds
│ + DataGateway│        │ + DataGateway  │   neutral ops and posts them via a DataGatewayClient
│   Client     │        │   Client       │
└──────┬───────┘        └──────┬────────┘
       │  HTTP + JSON (our generic op protocol), auth token │
       └───────────┬────────────┘
                   ▼
        ┌───────────────────────────┐
        │  orchestra-db (ACA)        │  TypeScript gateway. Generic op → SQL translator +
        │  @tursodatabase/database   │  identifier allow-list. minReplicas 0–1, maxReplicas 1,
        │  (Turso Rust engine)       │  Single revision mode, JWT auth. Runs migrations at startup.
        └───────────┬────────────────┘
                    │ SMB mount → /data
                    ▼
        ┌───────────────────────────┐
        │  Azure Files (Std HDD/SMB) │  orchestra.db (+ wal) + snapshots for backup
        └───────────────────────────┘
```

## .NET side (what changes, what doesn't)

> **Sequencing (decided 2026-07-31): access-control phase 5 lands first, and it has.** Both this work
> and `AccessScope` rewrite every repository method, so doing them in the wrong order means converting
> every call site twice. Phase 5 had to go first because it changes the *shape* of the queries — every
> read now carries a mandatory `TenantId` predicate that leads the `WHERE`, and every write stamps
> tenancy from the scope. The gateway's generic op protocol has to be designed against the queries we
> will actually run, not the unscoped ones that no longer exist.
>
> **What this means for the port:** the op-builder must express a required leading equality predicate
> (see `ScopeSql`), and `AccessScope` stays entirely on the .NET side — the gateway remains
> business-logic-free and knows nothing about tenants beyond `TenantId` being a column like any other.
> Scoping is the caller's invariant, enforced by the compiler in `Orchestra.Data`; pushing it into the
> gateway would put authorization in the DB tier, which is exactly what this design rejects.
>
> Also relevant: `001_baseline.sql` is now portable-flavoured *and* free of the transitional tenancy
> column defaults, so the SQLite DDL port is a straighter translation than it would have been.

- **Unchanged:** repository *business logic*, the domain POCOs (`AgentTask`, `Job`, …), the DI graph, and
  every caller of the repositories.
- **Changed:** each repository's query *construction* — from Dapper SQL strings to `DataGatewayClient`
  op-builder calls. Example: `TaskRepository.ListAsync`'s dynamic `WHERE` becomes a `where` object;
  `GetByIdAsync` becomes a `select … where Id eq id`.
- **New:** `IDataGatewayClient` + `HttpDataGatewayClient` (System.Net.Http.Json) posting ops and
  deserializing rows into the POCOs. Presents the JWT (managed identity / Entra) like other ACA hops.
- **Row → POCO mapping:** the gateway returns typed JSON rows; the client maps to POCOs. Watch the
  `DateTime`/`Kind` fidelity note (below) — store timestamps as ISO-8601 `Z` TEXT.

## Migrations

- Schema DDL runs at **gateway startup** against the local file via `@tursodatabase/database` (SQLite
  dialect). Keep a simple applied-migrations table (our own, or a JS migration lib) — DbUp is .NET-only
  and no longer in this path.
- The old `Migrations/SqlServer/` scripts become the reference for the SQLite DDL; port once, in the
  gateway repo.

## Configuration & rollout (dual-run)

- `Data:Provider = Direct | Gateway` (default `Direct` until cutover). `Direct` = today's Azure SQL +
  Dapper; `Gateway` = `HttpDataGatewayClient` against `orchestra-db`.
- Add `Services:OrchestraDb:BaseUrl` + JWT config.
- **A/B verification:** run the existing repository suite (`tests/Orchestra.Shared.Tests`) against both
  providers and diff. Add a fixture that boots the TS gateway on a temp Turso file (Testcontainers or a
  bun subprocess).

## Infra (bicep)

- `orchestra-db` container app (Node/bun image + the gateway): `minReplicas 0`/`maxReplicas 1`, Single
  revision mode, internal ingress + HTTP scaler, JWT auth.
- Azure Files (Std HDD, SMB): storage account + share mounted at `/data`.
- Grant `api`/`processor` network access + the JWT. Retire `sql`/`sql-roles` only after cutover.

## Phases

- **Phase 0 — Spikes (DONE).** Proved: (a) both .NET libSQL clients fail Dapper; (b) repository-over-HTTP
  round-trips cleanly with a plain SQLite backend; (c) the real query surface is small single-table CRUD.
- **Phase 1 — Protocol + gateway skeleton.** Define the op JSON schema; build the TS gateway on
  `@tursodatabase/database` with `select/insert/update/delete/count` + identifier allow-list; unit-test op
  → SQL. **Try-it-out slice:** Tasks + Jobs CRUD end-to-end through `/execute`.
- **Phase 2 — .NET client + repo port.** `IDataGatewayClient` + `HttpDataGatewayClient`; port the 5
  repos' query construction to op-builders behind the `Data:Provider` flag; run the repo suite against
  both providers and diff. Handle the one JOIN by decomposition.
- **Phase 3 — Migrations + batch envelope.** Startup DDL/migrations in the gateway; implement
  `/execute-batch` (transactional) even though nothing needs it yet.
- **Phase 4 — Infra + cutover.** Bicep for the gateway + Azure Files; deploy to scratch RG; flip
  `Data:Provider`; soak; retire SQL modules. Keep the flag for rollback.

## Risks / open questions

- **We own a mini query-gateway.** Identifier allow-listing, type mapping, pagination, and the where-DSL
  are real (if small) surface. Mitigated by how tiny the query set is; revisit adopting off-the-shelf
  (PostgREST/Prisma) only if the surface grows.
- **`@tursodatabase/database` is pre-1.0.** Pin the version; keep backups (Azure Files snapshots).
- **Two languages in the data path** (TS gateway, .NET clients) — but no *domain* duplication (gateway is
  generic), and TS is already first-class here.
- **`DateTime` fidelity:** store ISO-8601-`Z` TEXT; audit `.Kind`-sensitive code during the repo port.
- **Cold-start after scale-to-zero** on the gateway — measure; `minReplicas: 1` erases most of the cost
  win vs Basic SQL (then the payoff is architectural optionality — s09 §9).
- **Azure Files SMB + SQLite WAL crash-consistency** on ACA revision swaps — validate; single replica
  removes the multi-writer hazard (and Turso's MVCC helps), not fsync semantics.
- **Backup/restore:** Azure Files snapshots baseline; `@tursodatabase/sync` to Turso Cloud is a later
  option if RPO matters.

## Cost (target)

| Item | Est. monthly |
|---|---|
| Azure Files (Std HDD, few GB, SMB) | < $1 |
| `orchestra-db` ACA (scale-to-zero) | ~$0 idle; pennies active |
| **Total** | **< $1/mo** (vs ~$5/mo Basic DTU) |

Contingent on scale-to-zero being acceptable; `minReplicas: 1` erases most of the delta.

## Prior art (evaluated; build-minimal chosen)

PostgREST / Supabase (Postgres-only), Hasura (GraphQL), Prisma (Rust query engine, weak .NET), JSON:API,
Hrana batches (the transaction-envelope shape). All heavier than our tiny surface warrants — but the
reference designs for the op protocol and batch envelope are worth borrowing from.
