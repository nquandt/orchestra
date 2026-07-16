# OpenSpec: SQL-over-HTTP datastore — self-hosted libSQL/SQLite + official Turso .NET bindings

**Status:** 📝 Proposed / not started. Design record: [spec/spikes/s09-sql-over-http-overlay.md](../spikes/s09-sql-over-http-overlay.md).
**Owner:** Orchestra data layer (`Orchestra.Data`)
**Date:** 2026-07-15

## Summary

Replace the managed Azure SQL dependency with a **self-hosted, single-writer SQLite-family
database** (libSQL `sqld`) running as one Azure Container App, its data file on an Azure Files
(Standard HDD / SMB) share. The rest of Orchestra keeps talking **SQL through Dapper, unchanged**,
by registering the **official Turso .NET binding (`TursoConnection`)** behind the existing
`IDbConnectionFactory` seam. `TursoConnection` derives from `System.Data.Common.DbConnection` and
speaks to `sqld` over the **Hrana HTTP `/v2/pipeline`** protocol — so **no custom ADO shim is
needed** (this is the key change from the s09 exploration, which assumed we'd hand-write one).

Target cost: **sub-$1/mo** at single-user volume vs the current flat ~$5/mo Basic DTU.

This is deliberately the *cheap bootstrap tier* of a longer strategy: the value is the **seam**,
not the engine. Callers depend on `IDbConnection`; the engine behind it is swappable (SQLite →
managed Postgres/Neon → cluster) with dialect being the only real switching cost. See s09 §2, §5.

## Goals

1. **Keep the code we already wrote.** Dapper repositories, the repository pattern, and the DI
   graph are untouched. We swap only which `IDbConnection` implementation the factory returns.
2. **Single-writer DB service** in ACA: one `sqld` replica, owns the file, exposes SQL over HTTP.
3. **Storage on Azure Files** (Standard HDD, SMB) — no S3, no external SaaS, all in Azure.
4. **Dialect migration** of the 13 DbUp scripts and the T-SQL-specific queries to the SQLite
   flavor, with the old SQL Server path kept runnable side-by-side for A/B verification.
5. **Reversible + forward-compatible.** A config flag flips between the SQL Server factory and
   the Turso factory. Nothing in the callers knows which is live.

## Non-goals

- **No custom ADO.NET shim.** The official Turso binding is a real `DbConnection`; we consume it,
  we don't reimplement it. (Superseded design; see "What changed from s09" below.)
- **No multi-writer / horizontal write scaling.** Single primary, forever, for this tier. Read
  scaling (embedded replicas) is a *future* additive step, not part of this spec.
- **No bottomless/S3 replication.** Durability = Azure Files + share snapshots (see Risks).
- **No query-language change.** We stay on SQL. (SurrealDB and friends evaluated and rejected in
  s09 — proprietary query language = maximum lock-in.)
- **Not a general-purpose product yet.** Build it embedded-but-clean inside `Orchestra.Data`;
  extract to a reusable package only when a second project proves the shape (s09 §governance).

## What changed from s09

The s09 spike assumed we'd write an `HttpDbConnection : DbConnection` shim and a
transactions-over-HTTP protocol by hand. That entire component is **eliminated**: the official
`tursodatabase/turso` .NET binding already implements `DbConnection`/`DbCommand`/`DbDataReader`
(Dapper-compatible) and the Hrana remote protocol (including transactions). The remaining work is
hosting `sqld`, the SQL **dialect** port, and wiring/config. The seam-not-shim principle still
holds — we just found the shim pre-built.

## Architecture

```
┌──────────────┐        ┌───────────────┐
│  api (ACA)   │        │ processor(ACA)│
│ Dapper +     │        │ Dapper +      │
│ TursoConn    │        │ TursoConn     │   ← official Turso binding, behind IDbConnectionFactory
└──────┬───────┘        └──────┬────────┘
       │  Hrana HTTP /v2/pipeline│
       └───────────┬────────────┘
                   ▼
        ┌───────────────────────────┐
        │  orchestra-db (ACA)        │  libSQL sqld; minReplicas 0–1, maxReplicas 1,
        │  ghcr.io/tursodatabase/    │  Single revision mode, JWT/MI auth.
        │  libsql-server:<pinned>    │  Runs DbUp-SQLite at startup against the local file.
        └───────────┬────────────────┘
                    │ SMB mount → /var/lib/sqld
                    ▼
        ┌───────────────────────────┐
        │  Azure Files (Std HDD/SMB) │  orchestra.db + -wal  (+ snapshots for backup)
        └───────────────────────────┘
```

## Component 1 — the DB service (`orchestra-db`)

- **Engine: libSQL `sqld`**, image `ghcr.io/tursodatabase/libsql-server:<pinned>`. Stores the DB
  at `/var/lib/sqld`; we mount the Azure Files share there. Speaks Hrana over HTTP/WebSocket with
  JWT auth.
- **Single replica** (`maxReplicas: 1`, **Single** revision mode) — `sqld` is single-writer-primary,
  so this is required, not just chosen. `minReplicas: 0` for scale-to-zero (see cold-start risk).
- **Auth:** JWT / managed identity between api/processor and the db service (internal ingress).
- Note: `sqld` is in maintenance mode upstream (Turso's focus moved to the Rust rewrite). We accept
  this for the cheap tier; the seam means the engine is replaceable later without touching callers.

## Component 2 — client wiring (official Turso .NET binding)

- **Package:** `Turso` (official `tursodatabase/turso` .NET binding). Pin an explicit
  pre-release version (current: `0.7.0-pre.18`; targets net8/9/10).
- `TursoConnection` derives from `System.Data.Common.DbConnection`, so **Dapper uses it directly**
  — repositories are untouched.
- **New factory:** `TursoConnectionFactory : IDbConnectionFactory` whose `CreateConnection()`
  returns a `TursoConnection` built from the configured connection string. Registered behind the
  `Data:Provider` flag alongside the existing SqlClient `DbConnectionFactory`.
- **Connection string** (to our self-hosted `sqld`):
  - Prod (internal TLS): `Data Source=libsql://orchestra-db.internal;Auth Token=<jwt>`
  - Local/dev (plain HTTP): `Data Source=libsql://localhost:8080;Auth Token=<jwt>;Tls=False`
- **Transactions:** provided by the binding (Hrana). Verify Dapper's `IDbTransaction` usage in the
  repositories (e.g. `CompleteWithHandoffAsync`) commits/rolls back correctly through it.
- **Type round-tripping:** confirm our Dapper type handlers (`RegisterDapperTypeHandlers`) surface
  the same CLR types over `TursoConnection` as they did over SqlClient (dates as ISO-8601 TEXT,
  enums-as-strings, bool/int). Adjust handlers if SQLite's dynamic typing needs it.
- **Fallback (not planned, recorded):** if the official binding can't cleanly drive `sqld`, the
  community `Nelknet.LibSQL.Data` provider is a drop-in alternative (also `DbConnection`-based,
  purpose-built for libSQL, supports remote + embedded replica). Phase 0 decides.

## Component 3 — dialect migration (T-SQL → SQLite)

Concrete inventory in the current code (grepped): **13 DbUp scripts + 5 repositories**, ~89
SQL-Server-specific constructs. Known items to port:

| T-SQL construct (today) | SQLite/libSQL target |
|---|---|
| `IDENTITY(1,1)` | `INTEGER PRIMARY KEY AUTOINCREMENT` |
| `NVARCHAR(n)` / `DATETIME2` | `TEXT` (SQLite is dynamically typed) |
| `GETUTCDATE()` | `strftime('%Y-%m-%dT%H:%M:%fZ','now')` |
| `sys.tables` / `sys.indexes` probes (in `DatabaseMigrator`) | `sqlite_master` |
| `SELECT TOP 1 …` (`JobRepository`) | `… LIMIT 1` |
| `OFFSET n ROWS FETCH NEXT m ROWS ONLY` | `LIMIT m OFFSET n` |
| `MERGE` / upserts | `INSERT … ON CONFLICT(...) DO UPDATE` |
| `ISNULL` / `NEWID()` | `IFNULL` / app-generated ids (already string ids) |

Approach:
- New migration set under `Migrations/Sqlite/` (parallel to `Migrations/SqlServer/`), embedded as
  resources exactly like today. `DatabaseMigrator` gains a dialect switch (or a second class) and
  a SQLite journal probe (`sqlite_master` instead of `sys.tables`).
- **Migrations run at the `orchestra-db` container's own startup**, using **DbUp's SQLite provider
  (`Microsoft.Data.Sqlite`) against the local file** it owns — *not* remotely through Hrana. This
  keeps DbUp on a first-class local SQLite connection and avoids any "DbUp over the remote
  protocol" question. The `SchemaVersions` journal concept carries over unchanged.
- Audit the 5 repositories for `TOP` / `OFFSET…FETCH` / `ISNULL` and rewrite to the portable
  forms above. `SELECT *` stays fine.

## Configuration & rollout (dual-run)

- `Data:Provider = SqlServer | Turso` (default `SqlServer` until cutover). Selects which
  `IDbConnectionFactory` is registered in `Program.cs` (api + processor).
- `ConnectionStrings:orchestradb-v2` stays for the SqlServer path; add `Data:Turso:ConnectionString`
  (+ the JWT/MI) for the Turso path.
- **A/B verification:** run the same repository test suite (`tests/Orchestra.Shared.Tests`, which
  already has `TaskRepositoryListTests`, `JobEventRepositoryTests`, `SqlServerFixture`) against
  both providers and diff results. Add a `TursoFixture` (spins a local `sqld` container, or an
  in-process libSQL) mirroring `SqlServerFixture`.

## Infra (bicep)

- New module `infra/db-service/` (or extend `container-apps`): the `orchestra-db` container app
  running `libsql-server`, `minReplicas: 0`/`maxReplicas: 1`, **Single** revision mode, internal
  ingress + HTTP scaler, MI/JWT auth.
- Azure Files: storage account + file share; mount into the container app’s environment
  (`Microsoft.App/managedEnvironments/storages`) and reference the volume in the app template at
  `/var/lib/sqld`.
- Grant api/processor network access to the db service + the JWT/token they present.
- Retire the `sql`/`sql-roles` modules **only after** cutover is verified — keep both deployable
  during migration.

## Phases

- **Phase 0 — Spike (½ day):** run `sqld` locally in Docker; point the **official Turso .NET
  binding** at it and round-trip a Dapper `SELECT`/`INSERT`/transaction against a throwaway table.
  Confirm the official binding drives `sqld` cleanly; if not, retest with `Nelknet.LibSQL.Data`.
  Measure cold-start after scale-to-zero. *Exit:* Dapper works through `TursoConnection` → `sqld`,
  provider chosen.
- **Phase 1 — Client wiring:** add `TursoConnectionFactory : IDbConnectionFactory` + the
  `Data:Provider` flag; register in api + processor. Unit-test against Dapper.
- **Phase 2 — Dialect:** author `Migrations/Sqlite/`, teach `DatabaseMigrator` the SQLite journal
  probe + startup-migration path, port the repository queries. Run both provider suites; diff.
- **Phase 3 — Infra:** bicep for the `sqld` db service + Azure Files; deploy to a scratch RG; run
  the test suite against the live service.
- **Phase 4 — Cutover:** flip `Data:Provider` in one environment, migrate/seed data, soak, then
  retire the SQL modules. Keep the flag for rollback.

## Testing / verification

- Existing repository tests pass against **both** providers (dual fixture).
- Transaction correctness: a multi-statement write (e.g. `CompleteWithHandoffAsync`) commits
  atomically through the Turso binding; a forced failure rolls back.
- Crash/restart: kill the `sqld` container mid-write; verify WAL recovery, no corruption on the share.
- Cold start: measured first-query latency after scale-to-zero is within tolerance (define a
  number in Phase 0; if not, pin `minReplicas: 1` and re-check the cost win).

## Risks / open questions

- **Beta bindings.** The official Turso .NET binding is pre-1.0 (`0.7.0-pre.18`); API may change
  before v1. Pin the version; `Nelknet.LibSQL.Data` is the recorded fallback.
- **Official binding vs `sqld` pairing.** The official binding is built around Turso Database (the
  Rust rewrite) but speaks Hrana to a libSQL server — Phase 0 must confirm it drives *our* `sqld`,
  not just Turso Cloud.
- **Azure Files SMB + SQLite WAL crash-consistency** on ACA revision swaps/restarts. Single-writer
  removes the multi-writer hazard but not fsync semantics — validate in Phase 0/2.
- **libSQL maintenance-mode** — mitigated by the seam (engine replaceable without touching callers).
- **Cold-start economics** — if we must run `minReplicas: 1`, the DB service ≈ Basic SQL cost and
  the main win becomes architectural optionality, not dollars (s09 §9). Decide with real numbers.
- **Backup/restore** — Azure Files snapshots as the baseline; consider Litestream-style replication
  to Blob later if RPO matters.

## Cost (target)

| Item | Est. monthly |
|---|---|
| Azure Files (Std HDD, few GB, SMB) | < $1 |
| `orchestra-db` ACA (scale-to-zero) | ~$0 idle; pennies active |
| **Total** | **< $1/mo** (vs ~$5/mo Basic DTU) |

Contingent on scale-to-zero being acceptable; `minReplicas: 1` erases most of the delta.
