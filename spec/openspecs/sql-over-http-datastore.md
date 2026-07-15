# OpenSpec: SQL-over-HTTP datastore — self-hosted libSQL/SQLite on a file share

**Status:** 📝 Proposed / not started. Design record: [spec/spikes/s09-sql-over-http-overlay.md](../spikes/s09-sql-over-http-overlay.md).
**Owner:** Orchestra data layer (`Orchestra.Data`)
**Date:** 2026-07-15

## Summary

Replace the managed Azure SQL dependency with a **self-hosted, single-writer SQLite-family
database** running as one Azure Container App, its data file on an Azure Files (Standard HDD /
SMB) share. The rest of Orchestra keeps talking **SQL through Dapper**, unchanged, via a thin
**ADO.NET shim** behind the existing `IDbConnectionFactory` seam. The engine is **libSQL
(`sqld`)** or, if it disappoints, a ~small .NET wrapper around `Microsoft.Data.Sqlite`.

Target cost: **sub-$1/mo** at single-user volume vs the current flat ~$5/mo Basic DTU.

This is deliberately the *cheap bootstrap tier* of a longer strategy: the value is the **seam**,
not the engine. Callers depend on `IDbConnection`; the engine behind it is swappable (SQLite →
managed Postgres/Neon → cluster) with dialect being the only real switching cost. See s09 §2, §5.

## Goals

1. **Keep the code we already wrote.** Dapper repositories, the repository pattern, and the DI
   graph are untouched. Only the *transport* behind `IDbConnectionFactory` changes.
2. **Single-writer DB service** in ACA: one replica, owns the file, exposes SQL over HTTP.
3. **Storage on Azure Files** (Standard HDD, SMB) — no S3, no external SaaS, all in Azure.
4. **Dialect migration** of the 13 DbUp scripts and the T-SQL-specific queries to the
   libSQL/SQLite flavor, with the old SQL Server path kept runnable side-by-side for A/B
   verification.
5. **Reversible + forward-compatible.** A config flag flips between the SQL Server factory and
   the HTTP factory. Nothing in the callers knows which is live.

## Non-goals

- **No multi-writer / horizontal write scaling.** Single primary, forever, for this tier. Read
  scaling (embedded replicas) is a *future* additive step, not part of this spec.
- **No bottomless/S3 replication.** Durability = Azure Files + share snapshots (see Risks).
- **No query-language change.** We stay on SQL. (SurrealDB and friends evaluated and rejected in
  s09 — proprietary query language = maximum lock-in.)
- **Not a general-purpose product yet.** Build it embedded-but-clean inside `Orchestra.Data`;
  extract to a reusable package only when a second project proves the shape (s09 §governance).

## Architecture

```
┌──────────────┐        ┌───────────────┐
│  api (ACA)   │        │ processor(ACA)│
│ Dapper +     │        │ Dapper +      │
│ HttpDbConn   │        │ HttpDbConn    │   ← the shim, behind IDbConnectionFactory
└──────┬───────┘        └──────┬────────┘
       │   HTTP (SQL over HTTP)│
       └───────────┬───────────┘
                   ▼
        ┌───────────────────────────┐
        │  orchestra-db (ACA)        │  minReplicas 0–1, maxReplicas 1,
        │  libSQL sqld  (or .NET     │  Single revision mode, JWT/MI auth
        │  Microsoft.Data.Sqlite)    │
        └───────────┬────────────────┘
                    │ SMB mount → /var/lib/sqld  (sqld) or /data (.NET)
                    ▼
        ┌───────────────────────────┐
        │  Azure Files (Std HDD/SMB) │  orchestra.db + -wal  (+ snapshots for backup)
        └───────────────────────────┘
```

## Component 1 — the DB service (`orchestra-db`)

Two candidate implementations; the shim's upper half is identical for both, so this choice is
**deferrable and reversible**.

### Option A (preferred first attempt): libSQL `sqld`
- Image `ghcr.io/tursodatabase/libsql-server:latest`; stores DB at `/var/lib/sqld`.
- Speaks libSQL's **Hrana** protocol over HTTP/WebSocket, JWT auth.
- Pro: proven server, batched-transaction protocol already exists, zero DB code to write.
- Con: libSQL is in **maintenance mode** (Turso's focus moved to the Rust rewrite — s09 §prior
  art); .NET client is second-class; backup isn't Azure-native.

### Option B (fallback): thin .NET service over `Microsoft.Data.Sqlite`
- A minimal ASP.NET Core app: one endpoint (`POST /sql`) that accepts `{ sql, params, txId? }`,
  runs it against a **WAL-mode** SQLite file on the mount, returns rows as JSON.
- Pro: 100% .NET + Azure-native, we own the protocol, no dependency on a winding-down engine,
  Azure Files snapshot backup fits naturally.
- Con: we write (and test) the server and its transaction/session handling ourselves.

### Option C (noted alternative — may eliminate the shim entirely): embedded replicas
- If libSQL's **.NET embedded-replica** support is viable: each app keeps a *local* SQLite file
  synced to the `sqld` primary, and points **`Microsoft.Data.Sqlite` (a real ADO provider Dapper
  already supports)** at that local file. Writes forward to the primary; reads are local.
- Pro: **no custom ADO shim, no remote-transaction protocol** — the biggest chunk of Component 2
  disappears. Keeps single-writer-primary.
- Con: per-replica local file (ephemeral ACA disk, re-syncs on cold start), forwarded-write
  latency, ties us to the libSQL .NET embedded client's maturity.

**Decision rule:** Phase 0 spike evaluates A and C in an afternoon. If C's .NET embedded-replica
path is solid, take it (least code). Else build B and the shim (Component 2). Adopt A only if its
.NET client cleanly backs the shim *and* we accept the maintenance-mode risk.

## Component 2 — the ADO.NET shim (`HttpDbConnection`)

Only needed for Options A/B (not C). Dapper needs a real ADO.NET surface. Implement the minimal
`System.Data.Common` subset Dapper actually calls, split into two halves:

- **ADO adapter (stable, backend-agnostic):** `HttpDbConnection : DbConnection`,
  `HttpDbCommand : DbCommand`, `HttpDbDataReader : DbDataReader`, `HttpDbParameter`,
  `HttpDbParameterCollection`, `HttpDbTransaction`. This is what Dapper binds to; it never
  changes when the backend changes.
- **Transport (pluggable, backend-specific):** serializes `(sql, parameters, txId?)` to the wire
  (Hrana for A, our JSON for B) and rehydrates rows into the reader.

Requirements:
- `CreateConnection()` returns an `HttpDbConnection`; register it as the `IDbConnectionFactory`
  implementation behind a config flag (keep `DbConnectionFactory`/SqlClient path intact).
- **Parameters ship out-of-band** (never string-concatenated) — injection posture unchanged.
- Must round-trip our Dapper type handlers (`RegisterDapperTypeHandlers`) — the reader must
  surface the same CLR types the SqlClient path did (dates, enums-as-strings, etc.).
- Async: implement `ExecuteReaderAsync` / `ExecuteNonQueryAsync` / `ExecuteScalarAsync` so Dapper's
  async calls don't sync-over-async.

### Transactions over HTTP
SQL transactions are stateful; HTTP is not. Two supported patterns:
- **Batched unit-of-work (default):** send a whole `BEGIN…COMMIT` batch in one request. Our
  writes are mostly single-statement or small units, so this covers the common case (s09 §6).
- **Session/`txId` (only if needed):** `BeginTransaction` allocates a server-side transaction id
  the shim threads onto subsequent commands until commit/rollback. Adds server state + timeout
  handling; implement only if a real multi-statement transaction needs it.

## Component 3 — dialect migration (T-SQL → libSQL/SQLite)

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
- Keep DbUp: it has SQLite support, so the **migration *pattern* is preserved** — only the script
  dialect and the existence-probes change. The `SchemaVersions` journal concept carries over.
- Audit the 5 repositories for the `TOP` / `OFFSET…FETCH` / any `ISNULL` usages and rewrite to the
  portable forms above. `SELECT *` stays fine.

## Configuration & rollout (dual-run)

- `Data:Provider = SqlServer | HttpSqlite` (default `SqlServer` until cutover). Selects which
  `IDbConnectionFactory` is registered in `Program.cs` (api + processor).
- `ConnectionStrings:orchestradb-v2` stays for the SqlServer path; add `Data:HttpEndpoint` +
  auth for the HTTP path.
- **A/B verification:** run the same repository test suite (`tests/Orchestra.Shared.Tests`,
  which already has `TaskRepositoryListTests`, `JobEventRepositoryTests`, `SqlServerFixture`)
  against both providers and diff results. Add a `SqliteFixture` mirroring `SqlServerFixture`.

## Infra (bicep)

- New module `infra/db-service/` (or extend `container-apps`): the `orchestra-db` container app,
  `minReplicas: 0`/`maxReplicas: 1`, **Single** revision mode, HTTP scaler, MI auth.
- Azure Files: storage account + file share; mount into the container app’s environment
  (`Microsoft.App/managedEnvironments/storages`) and reference the volume in the app template.
- Grant api/processor network access to the db service (internal ingress) + the token/MI it
  expects.
- Retire the `sql`/`sql-roles` modules **only after** cutover is verified — keep both deployable
  during migration.

## Phases

- **Phase 0 — Spike (½ day):** stand up `sqld` (Option A) and test Option C's .NET embedded
  replica against Dapper with a throwaway table. Decide A/B/C. Measure cold-start after
  scale-to-zero. *Exit:* a Dapper `SELECT`/`INSERT` round-trips through the chosen path.
- **Phase 1 — Shim (or embedded provider):** implement the ADO adapter + transport (skip if C),
  behind `IDbConnectionFactory` + the `Data:Provider` flag. Unit-test against Dapper directly.
- **Phase 2 — Dialect:** author `Migrations/Sqlite/`, teach `DatabaseMigrator` the SQLite journal
  probe, port repository queries. Run both provider suites; diff.
- **Phase 3 — Infra:** bicep for the db service + Azure Files; deploy to a scratch RG; run the
  test suite against the live service.
- **Phase 4 — Cutover:** flip `Data:Provider` in one environment, migrate/seed data, soak, then
  retire the SQL modules. Keep the flag for rollback.

## Testing / verification

- Existing repository tests pass against **both** providers (dual fixture).
- Transaction correctness: a multi-statement write (e.g. `CompleteWithHandoffAsync`) commits
  atomically over the chosen transaction pattern; a forced failure rolls back.
- Crash/restart: kill the db container mid-write; verify WAL recovery, no corruption on the share.
- Cold start: measured first-query latency after scale-to-zero is within tolerance (define a
  number in Phase 0; if not, pin `minReplicas: 1` and re-check the cost win).

## Risks / open questions

- **Azure Files SMB + SQLite WAL crash-consistency** on ACA revision swaps/restarts. Single-writer
  removes the multi-writer hazard but not fsync semantics — validate in Phase 0/2.
- **libSQL maintenance-mode** (Option A) — mitigated by keeping the transport pluggable and Option
  B as a fully-owned fallback.
- **.NET embedded-replica maturity** (Option C) — the thing that decides whether we avoid the shim.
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
