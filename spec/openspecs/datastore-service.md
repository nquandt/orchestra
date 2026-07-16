# OpenSpec: Orchestra datastore service (repository API over a single-writer SQLite file)

**Status:** 🧪 Prototype proven 2026-07-15 (Phase 0 spike passed). Supersedes
[sql-over-http-datastore.md](./sql-over-http-datastore.md).
Design record: [spec/spikes/s09-sql-over-http-overlay.md](../spikes/s09-sql-over-http-overlay.md).
**Owner:** Orchestra data layer (`Orchestra.Data`)
**Date:** 2026-07-15

## Why this supersedes the "swap the IDbConnection client" plan

The prior plan (`sql-over-http-datastore.md`) kept Dapper in `api`/`processor` and swapped only the
`IDbConnection` implementation to a remote libSQL client pointed at `sqld`. **The Phase 0 spike killed
that plan** (see s09 §0):

- The **official Turso .NET binding is embedded-only** — no remote mode at all, so it cannot talk to a
  self-hosted `sqld`.
- The **`Nelknet.LibSQL` fallback** connects to `sqld` remotely but **breaks Dapper**: strict literal
  `@param` matching (fixable) *and* `DbDataReader.GetFieldType` throws unconditionally (blocking — no
  `Query<T>` works). Rescuing it needs a bespoke reader shim — the very thing the plan promised to avoid.

So "swap one client, no shim" is not achievable today. **This spec moves the network seam up one layer**
— from the SQL/`IDbConnection` boundary to the **repository boundary** — which the codebase already
supports cleanly.

## Key enabling fact

`api`/`processor` **never touch Dapper**. They depend on concrete repository classes
(`TaskRepository`, `JobRepository`, `JobEventRepository`, `ProjectRepository`, `RepoRepository`), each a
domain-typed, method-based API (`Task<AgentTask?> GetByIdAsync(string id)`, `CreateAsync`, …) with Dapper
fully encapsulated inside. So the repository interface *is already* the abstraction to put on the wire.

## Architecture

```
┌──────────────┐        ┌───────────────┐
│  api (ACA)   │        │ processor(ACA)│
│  I*Repository│        │  I*Repository │   ← thin HTTP repository clients (Http*Repository)
│  HTTP client │        │  HTTP client  │      injected behind I*Repository interfaces
└──────┬───────┘        └──────┬────────┘
       │  HTTP + JSON (domain DTOs), auth token │
       └───────────┬────────────┘
                   ▼
        ┌───────────────────────────┐
        │  orchestra-db (ACA)        │  ASP.NET service. Hosts the REAL repositories
        │  Dapper + Microsoft.Data.  │  (Dapper + SQL, verbatim). minReplicas 0–1,
        │  Sqlite, owns the file     │  maxReplicas 1, Single revision mode, JWT auth.
        │  Runs DbUp-SQLite at start │
        └───────────┬────────────────┘
                    │ SMB mount → /var/lib/orchestra-db
                    ▼
        ┌───────────────────────────┐
        │  Azure Files (Std HDD/SMB) │  orchestra.db (+ -wal) + snapshots for backup
        └───────────────────────────┘
```

## Engine decision: `Microsoft.Data.Sqlite`, not libSQL (for now)

Once **we** own the DB process, the libSQL/Turso question mostly evaporates for the cheap tier. The
service needs a working local SQLite engine that is Dapper- and DbUp-clean. That is **`Microsoft.Data.
Sqlite`** — mature, first-class Dapper support, DbUp SQLite provider, plain `.db` file. It has **none** of
the Turso/Nelknet Dapper bugs the spike found.

libSQL/Turso becomes a **future in-service engine swap**, not an MVP dependency: if we later want embedded
replicas, Turso Cloud sync, or the Rust engine's MVCC concurrent writes, we change the connection factory
*inside the service* — `api`/`processor` (which now speak the repository HTTP API) never notice. The seam
is strictly stronger than the old `IDbConnectionFactory` one.

## What we keep vs. what's new

| Keep (unchanged) | New (small, boring plumbing) |
|---|---|
| All repository **SQL** and Dapper mechanics (move into the service) | `I*Repository` interfaces extracted from the existing method signatures |
| The `AgentTask`/`Job`/… domain POCOs (`Orchestra.Domain`) — serialize as JSON | One `Http*Repository` client per repo (implements the same interface) |
| The `IDbConnectionFactory` seam (now used *inside* the service) | `orchestra-db` ASP.NET host: maps each repository method to an endpoint |
| DbUp migration model (`SchemaVersions` journal) | A `Migrations/Sqlite/` set (T-SQL → SQLite dialect port) |

**Transactions stop being a distributed problem.** A multi-statement unit like `JobRepository.
CompleteWithHandoffAsync` moves wholesale into the service and runs as **one in-process Dapper
transaction**. No baton/session/sticky-connection machinery, no transactions-over-HTTP — the single
hardest part of the old shim idea simply disappears.

## Phase 0 prototype — PASSED (2026-07-15)

Built a throwaway `DbService` (ASP.NET minimal API) + `ClientTest` console, both referencing the **real
`Orchestra.Domain`**, using the **real `TaskRepository` SQL** with its `Tasks` table ported to SQLite
dialect. Service ran Dapper + `Microsoft.Data.Sqlite` against a temp `.db`; client used an
`ITaskRepository` HTTP implementation. Verified:

- `CreateAsync` → `GetByIdAsync` full **field round-trip OK** (strings, `int`, `Status` normalization,
  `DateTime`, and `null` nullables all correct) through JSON → HTTP → Dapper → SQLite → back.
- `UpdateAsync` (status + `StartedAt`) persisted and re-read correctly.
- `ListAsync` returned the expected set.
- **No parameter-prefix or `GetFieldType` problems** — `Microsoft.Data.Sqlite` is Dapper-clean, unlike
  both libSQL clients.

**One fidelity note:** `Microsoft.Data.Sqlite` stores `DateTime` as TEXT and does **not** preserve
`DateTimeKind` (a UTC value comes back as `Unspecified`, no `Z`). Values compare equal because
`DateTime` equality ignores `Kind`, and our code uses `DateTime.UtcNow` throughout, so this is benign —
but any code that inspects `.Kind` or formats with `o`/`Z` should be audited during the port, or we store
ISO-8601-with-`Z` TEXT explicitly.

## Goals

1. **Keep 100% of the SQL/Dapper investment** — repositories move into the service verbatim (modulo the
   dialect port); no rewrite of query logic.
2. **Callers untouched at the seam.** `api`/`processor` depend on `I*Repository`; the implementation is
   swapped from "in-proc Dapper" to "HTTP client" via DI registration only.
3. **Single-writer DB service** in ACA: one replica owns a SQLite file on Azure Files.
4. **Reversible + forward-compatible.** A config flag chooses in-proc-Dapper vs HTTP-client repositories,
   so we can run the old direct-SQL path and the new service path side by side during migration.
5. **Engine-swappable inside the service** (SQLite → libSQL/Turso → Postgres) with dialect the only cost.

## Non-goals

- **No custom ADO.NET provider / no SQL-over-HTTP shim / no custom Hrana server.** The seam is the
  repository API, transported as plain JSON. (Supersedes both the s09 overlay shim and the libSQL-client
  approaches — all evaluated, all rejected by Phase 0.)
- **No multi-writer / horizontal write scaling.** Single primary for this tier.
- **No query-language change.** Stay on SQL inside the service.
- **Not a general-purpose data API yet.** Build it clean but Orchestra-specific; the endpoints mirror the
  repository methods, nothing more.

## Components

### 1 — `orchestra-db` service
- ASP.NET (minimal API). References `Orchestra.Domain` + the repository classes. Uses Dapper +
  `Microsoft.Data.Sqlite` behind `IDbConnectionFactory` against a file at `/var/lib/orchestra-db`.
- Endpoints mirror repository methods 1:1 (`GET /tasks/{id}`, `GET /tasks`, `POST /tasks`, `PUT
  /tasks/{id}`, … per repo). Multi-statement transactions are single endpoints.
- Runs **DbUp-SQLite at startup** against the local file it owns (not remote). `SchemaVersions` journal
  carries over; journal-existence probe switches `sys.tables` → `sqlite_master`.
- Single replica (`maxReplicas: 1`, **Single** revision mode); `minReplicas: 0` for scale-to-zero
  (cold-start risk, see Risks). JWT auth on ingress.

### 2 — repository clients in `api`/`processor`
- Extract `I{Job,JobEvent,Task,Project,Repo}Repository` from the existing public methods.
- Add `Http{...}Repository` implementations (System.Net.Http.Json). Register behind a `Data:Provider`
  flag: `Direct` (today's in-proc Dapper repos) or `Service` (HTTP clients).
- Present the JWT (managed identity / Entra) on each call, same pattern as other ACA-to-ACA hops.

### 3 — dialect port (T-SQL → SQLite)
Same inventory as the prior spec (13 DbUp scripts + 5 repos, ~89 T-SQL constructs): `IDENTITY` →
`AUTOINCREMENT`, `NVARCHAR`/`DATETIME2` → `TEXT`, `GETUTCDATE()` → `strftime(...)`, `sys.tables` →
`sqlite_master`, `TOP n` → `LIMIT n`, `OFFSET…FETCH` → `LIMIT…OFFSET`, `MERGE` → `INSERT … ON CONFLICT`.
Author under `Migrations/Sqlite/`; keep `Migrations/SqlServer/` runnable for A/B verification. Audit
`DateTime.Kind` usage per the fidelity note above.

## Configuration & rollout (dual-run)
- `Data:Provider = Direct | Service` (default `Direct` until cutover). `Direct` = existing Azure SQL path;
  `Service` = HTTP repository clients against `orchestra-db`.
- Add `Services:OrchestraDb:BaseUrl` + JWT config for the service path.
- **A/B verification:** run the existing repository test suite (`tests/Orchestra.Shared.Tests`:
  `TaskRepositoryListTests`, `JobEventRepositoryTests`, `SqlServerFixture`) against **both** providers and
  diff. Add an `OrchestraDbFixture` that boots the service on a temp SQLite file.

## Infra (bicep)
- New `orchestra-db` container app: `minReplicas 0`/`maxReplicas 1`, Single revision mode, internal
  ingress + HTTP scaler, JWT auth.
- Azure Files (Std HDD, SMB): storage account + share, mounted at `/var/lib/orchestra-db`.
- Grant `api`/`processor` network access + the JWT.
- Retire the `sql`/`sql-roles` modules only after cutover is verified.

## Phases
- **Phase 0 — Spike (DONE).** Prototype passed: repository-API-over-HTTP with Dapper +
  `Microsoft.Data.Sqlite` round-trips the real `AgentTask` through the real `TaskRepository` SQL.
- **Phase 1 — Interfaces + clients.** Extract `I*Repository`; add `Http*Repository` + the `Data:Provider`
  flag; register in `api`/`processor`. Unit-test the clients against a locally-hosted service.
- **Phase 2 — The service.** Stand up `orchestra-db`, host all 5 repositories, map endpoints, wire
  DbUp-SQLite startup migration.
- **Phase 3 — Dialect.** Author `Migrations/Sqlite/`, port repo queries, run both provider suites and diff.
- **Phase 4 — Infra + cutover.** Bicep for the service + Azure Files; deploy to scratch RG; flip
  `Data:Provider` in one environment; soak; retire SQL modules. Keep the flag for rollback.

## Risks / open questions
- **Cold-start after scale-to-zero** on the DB tier — measure; `minReplicas: 1` erases most of the cost
  win vs Basic SQL (then the payoff is architectural optionality, not dollars — s09 §9).
- **Azure Files SMB + SQLite WAL crash-consistency** on ACA revision swaps/restarts — validate; single
  replica removes the multi-writer hazard but not fsync semantics.
- **`DateTime` Kind fidelity** (see prototype note) — audit during the dialect port.
- **New surface to maintain**: one endpoint + one client method per repository method (~30 methods). This
  is mechanical, low-risk plumbing — but it is real code and a shared contract to keep in sync. A source
  generator over the `I*Repository` interfaces could remove the boilerplate later.
- **Backup/restore**: Azure Files snapshots baseline; consider Litestream-style Blob replication if RPO
  matters.

## Cost (target)
| Item | Est. monthly |
|---|---|
| Azure Files (Std HDD, few GB, SMB) | < $1 |
| `orchestra-db` ACA (scale-to-zero) | ~$0 idle; pennies active |
| **Total** | **< $1/mo** (vs ~$5/mo Basic DTU) |

Contingent on scale-to-zero being acceptable; `minReplicas: 1` erases most of the delta.
