# OpenSpec: Self-hosted libSQL datastore (sqld + official Turso .NET bindings, no shim)

**Status:** ⛔ SUPERSEDED (2026-07-15) by [datastore-service.md](./datastore-service.md). The Phase 0
spike (s09 §0) disproved this plan's core premise: the official Turso .NET binding is embedded-only (no
remote mode) and the `Nelknet.LibSQL` fallback breaks Dapper (`GetFieldType` throws unconditionally). We
moved the network seam up to the **repository** layer and run the real repositories inside a small service
over `Microsoft.Data.Sqlite` instead of swapping the `IDbConnection` client. Kept below for history.

**Status (original):** 📝 Proposed / not started. Design record: [spec/spikes/s09-sql-over-http-overlay.md](../spikes/s09-sql-over-http-overlay.md).
**Owner:** Orchestra data layer (`Orchestra.Data`)
**Date:** 2026-07-15

## Summary

Replace the managed Azure SQL dependency with a **self-hosted, single-writer libSQL server
(`sqld`)** running as one Azure Container App, its database file on an Azure Files (Standard HDD /
SMB) share. The rest of Orchestra keeps talking **SQL through Dapper, unchanged**, by registering
the **official Turso .NET provider (`Turso.Data.Sqlite`)** behind the existing
`IDbConnectionFactory` seam, in **remote mode** against `sqld`. It derives from
`System.Data.Common.DbConnection` and connects over HTTP (Hrana) with an auth token — so **there
is no custom shim and no custom server to build**. If the official binding can't cleanly drive
`sqld`, we **fall back to `Nelknet.LibSQL`** (a libSQL-purpose-built ADO.NET provider). The only
real code work is the SQL **dialect port** (T-SQL → SQLite).

Target cost: **sub-$1/mo** at single-user volume vs the current flat ~$5/mo Basic DTU.

This is deliberately the *cheap bootstrap tier* of a longer strategy: the value is the **seam**,
not the engine. Callers depend on `IDbConnection`; the engine behind it is swappable (libSQL →
Turso-Rust → managed Postgres/Neon → cluster) with dialect being the only real switching cost.
See s09 §2, §5.

## Engine decision (and why not Turso-Rust yet)

We use **libSQL `sqld`** as the server **for now**. We evaluated the Turso Rust rewrite
(`tursodatabase/turso`) and confirmed it is **embedded/in-process only — it has no server/daemon
mode** (no `turso serve`, no built-in Hrana server; only a CLI shell, embedded bindings, and an
MCP mode for AI assistants). To self-host the Rust engine we'd have to **build our own Hrana
server** around the embedded engine — real, ongoing work. We defer that: `sqld` is a ready-made
Hrana server today, and the `IDbConnectionFactory` seam lets us swap to a self-hosted Turso-Rust
server later without touching any caller. If/when Turso ships a server daemon (or we decide the
Rust engine's MVCC concurrent writes are worth building a Hrana server for), that becomes an
engine swap, not a rewrite.

## Client decision

**Primary: official Turso .NET provider** (`Turso.Data.Sqlite` facade + `Turso.Raw`, from
`tursodatabase/turso`). It derives from `DbConnection` (Dapper-compatible) and its managed HTTP
pipeline can talk to a **remote libSQL/Turso database over Hrana** with `ExecuteReader/Scalar/
NonQuery`, remote transactions, and ADO.NET batch execution. We point its **remote mode** at our
self-hosted `sqld`. Preferred because it's the vendor-official, actively-developed binding and
keeps a clean path toward the Turso-Rust engine later.

**Fallback: `Nelknet.LibSQL`** (MIT, v0.2.x). Also `DbConnection`-based and Dapper-compatible, but
**purpose-built for libSQL/`sqld`** — so if the official binding's remote mode doesn't cleanly
drive our self-hosted `sqld` (it's oriented around Turso-Rust + Turso Cloud), Nelknet is the
drop-in swap. Phase 0 decides. Both are pre-1.0; pin an explicit version either way.

## Goals

1. **Keep the code we already wrote.** Dapper repositories, the repository pattern, and the DI
   graph are untouched. We swap only which `IDbConnection` implementation the factory returns.
2. **Single-writer DB service** in ACA: one `sqld` replica, owns the file, exposes SQL over HTTP.
3. **Storage on Azure Files** (Standard HDD, SMB) — no S3, no external SaaS, all in Azure.
4. **Dialect migration** of the 13 DbUp scripts and the T-SQL-specific queries to SQLite, with
   the old SQL Server path kept runnable side-by-side for A/B verification.
5. **Reversible + forward-compatible.** A config flag flips between the SQL Server factory and the
   libSQL factory. Nothing in the callers knows which is live.

## Non-goals

- **No custom shim, no custom server.** `sqld` is the server; an off-the-shelf ADO.NET provider
  (official Turso binding, or Nelknet fallback) is the client. We build neither. (This supersedes
  the s09 "SQL-over-HTTP overlay" shim and the "build our own Hrana server over embedded Turso-Rust"
  idea — both evaluated, both deferred; see above.)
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
│ Turso.Data   │        │ Turso.Data    │   ← official Turso binding (remote), behind IDbConnectionFactory
│ .Sqlite      │        │ .Sqlite       │      (Nelknet.LibSQL = fallback)
└──────┬───────┘        └──────┬────────┘
       │  Hrana HTTP + auth token│
       └───────────┬────────────┘
                   ▼
        ┌───────────────────────────┐
        │  orchestra-db (ACA)        │  libSQL sqld; minReplicas 0–1, maxReplicas 1,
        │  ghcr.io/tursodatabase/    │  Single revision mode, JWT auth.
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
  JWT auth (public key on the server, client presents a signed JWT).
- **Single replica** (`maxReplicas: 1`, **Single** revision mode) — `sqld` is single-writer-primary,
  so this is required, not just chosen. `minReplicas: 0` for scale-to-zero (see cold-start risk).
- Note: `sqld`/libSQL is in maintenance mode upstream (Turso's focus moved to the Rust rewrite).
  We accept this for the cheap tier; the seam means the engine is replaceable without touching
  callers.

## Component 2 — client wiring (official Turso binding, Nelknet fallback)

- **Package (primary):** `Turso.Data.Sqlite` (+ `Turso.Raw`), from `tursodatabase/turso`. Pin an
  explicit pre-release version (current line: `0.7.0-pre.x`; targets net8/9/10).
- Its connection type derives from `DbConnection`, so **Dapper uses it directly** — repositories
  are untouched.
- **New factory:** `TursoConnectionFactory : IDbConnectionFactory` whose `CreateConnection()`
  returns the Turso connection from the configured connection string. Registered behind the
  `Data:Provider` flag alongside the existing SqlClient `DbConnectionFactory`.
- **Connection string** (remote mode → our self-hosted `sqld`):
  - Prod (internal TLS): `Data Source=libsql://orchestra-db.internal;Auth Token=<jwt>`
  - Local/dev (plain HTTP): `Data Source=libsql://localhost:8080;Auth Token=<jwt>;Tls=False`
- **Transactions & parameters:** the binding backs remote transactions + ADO.NET batch execution
  over Hrana. Verify the repositories' transactional writes (e.g. `CompleteWithHandoffAsync`)
  commit/roll back correctly through it.
- **Type round-tripping:** confirm our Dapper type handlers (`RegisterDapperTypeHandlers`) surface
  the same CLR types as SqlClient did (dates as ISO-8601 TEXT, enums-as-strings, bool/int). Adjust
  handlers if SQLite's dynamic typing needs it.
- **Native dependency:** the binding ships native runtime targets (with NativeAOT companion
  packages available); confirm the native lib loads in the api/processor container images for their
  target RID — validate in the Docker build.
- **Fallback wiring:** if Phase 0 shows the official binding can't cleanly drive `sqld`, swap the
  factory to a `LibSqlConnectionFactory` over **`Nelknet.LibSQL`** (`LibSQLConnection`, remote
  `Data Source=https://orchestra-db.internal;Auth Token=<jwt>`). Same seam, same `Data:Provider`
  flag — only the package + factory implementation change.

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
  `IDbConnectionFactory` is registered in `Program.cs` (api + processor). The `Turso` value maps to
  the official-binding factory, or the Nelknet fallback factory if Phase 0 flips us to it.
- `ConnectionStrings:orchestradb-v2` stays for the SqlServer path; add
  `Data:Turso:ConnectionString` (+ the JWT) for the libSQL-remote path.
- **A/B verification:** run the same repository test suite (`tests/Orchestra.Shared.Tests`, which
  already has `TaskRepositoryListTests`, `JobEventRepositoryTests`, `SqlServerFixture`) against
  both providers and diff results. Add a `TursoFixture` (spins a local `sqld` container) mirroring
  `SqlServerFixture`.

## Infra (bicep)

- New module `infra/db-service/` (or extend `container-apps`): the `orchestra-db` container app
  running `libsql-server`, `minReplicas: 0`/`maxReplicas: 1`, **Single** revision mode, internal
  ingress + HTTP scaler, JWT auth.
- Azure Files: storage account + file share; mount into the container app’s environment
  (`Microsoft.App/managedEnvironments/storages`) and reference the volume in the app template at
  `/var/lib/sqld`.
- Grant api/processor network access to the db service + the JWT they present.
- Retire the `sql`/`sql-roles` modules **only after** cutover is verified — keep both deployable
  during migration.

## Phases

- **Phase 0 — Spike (½ day):** run `sqld` locally in Docker; point the **official Turso .NET
  binding** (remote mode) at it and round-trip a Dapper `SELECT`/`INSERT`/transaction against a
  throwaway table. **If it can't cleanly drive `sqld`, retry with `Nelknet.LibSQL`** and pick the
  winner. Confirm the native lib loads in our container base image. Measure cold-start after
  scale-to-zero. *Exit:* Dapper round-trips to `sqld`, provider chosen.
- **Phase 1 — Client wiring:** add the chosen `IDbConnectionFactory` (`TursoConnectionFactory` or
  the Nelknet fallback) + the `Data:Provider` flag; register in api + processor. Unit-test against
  Dapper.
- **Phase 2 — Dialect:** author `Migrations/Sqlite/`, teach `DatabaseMigrator` the SQLite journal
  probe + startup-migration path, port the repository queries. Run both provider suites; diff.
- **Phase 3 — Infra:** bicep for the `sqld` db service + Azure Files; deploy to a scratch RG; run
  the test suite against the live service.
- **Phase 4 — Cutover:** flip `Data:Provider` in one environment, migrate/seed data, soak, then
  retire the SQL modules. Keep the flag for rollback.

## Testing / verification

- Existing repository tests pass against **both** providers (dual fixture).
- Transaction correctness: a multi-statement write (e.g. `CompleteWithHandoffAsync`) commits
  atomically through the chosen provider; a forced failure rolls back.
- Crash/restart: kill the `sqld` container mid-write; verify WAL recovery, no corruption on the share.
- Cold start: measured first-query latency after scale-to-zero is within tolerance (define a
  number in Phase 0; if not, pin `minReplicas: 1` and re-check the cost win).

## Risks / open questions

- **Pre-1.0/beta clients.** The official Turso binding is pre-release (`0.7.0-pre.x`); the Nelknet
  fallback is v0.2.x. APIs may change before v1 — pin whichever we choose.
- **Official-binding vs `sqld` pairing.** The official binding is oriented around Turso-Rust +
  Turso Cloud; Phase 0 must confirm its remote mode drives *our self-hosted* `sqld`. If not,
  `Nelknet.LibSQL` (purpose-built for libSQL) is the fallback.
- **Native interop in-container.** Both bindings carry native deps — confirm the native library
  loads in the api & processor container images (RID/base-image check, Phase 0).
- **Azure Files SMB + SQLite WAL crash-consistency** on ACA revision swaps/restarts. Single-writer
  removes the multi-writer hazard but not fsync semantics — validate in Phase 0/2.
- **libSQL maintenance-mode** — mitigated by the seam (engine replaceable without touching callers;
  Turso-Rust server is the likely future swap, once it exists).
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
