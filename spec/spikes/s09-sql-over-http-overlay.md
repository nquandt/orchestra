# S-09: SQL-over-HTTP Overlay (single-writer DB service on a shared file store)

**Date:** 2026-07-15
**Status:** 🧪 Phase 0 spike run 2026-07-15 — **both candidate .NET clients fail to drive self-hosted `sqld` through Dapper.** See "Phase 0 results" below.
**Question:** Can we run our own tiny .NET "database service" in Azure Container Apps that
(a) owns a single SQLite (or file-backed) database on a shared file store, (b) exposes it
to the rest of Orchestra over **HTTP instead of a raw SQL Server TCP connection**, and
(c) lets us **keep essentially all of our existing Dapper + DbUp code** by swapping only the
transport underneath `IDbConnection`? Goal: collapse to a cheap single-reader/single-writer
now, without foreclosing a future move back to managed SQL *or* forward to a horizontally
scaled compute layer (à la Neon / Turso / SurrealDB).

---

## 0. Phase 0 results (spike run 2026-07-15)

Ran the Phase 0 spike from the OpenSpec: `sqld` in Docker (`ghcr.io/tursodatabase/libsql-server:latest`,
primary mode, HTTP :8080, no auth), then a throwaway .NET 10 console app doing Dapper
`SELECT`/`INSERT`/transaction round-trips. **Result: neither the primary nor the fallback client
cleanly drives self-hosted `sqld` via Dapper.**

**The server side is fine.** `sqld` came up, `/health` OK, and the Hrana `/v2/pipeline` HTTP endpoint
executed SQL correctly. No problem hosting the engine.

**Client 1 — official Turso binding (`Turso.Data.Sqlite` 0.7.0-pre.10) — DISQUALIFIED: embedded-only.**
It has **no remote mode**. `Data Source` is treated as a *local file path*: `http://localhost:8080`
throws `I/O error (open): invalid filename`, and `Data Source=localhost:8080` silently created a local
file named `localhost` (SELECT 1 "worked" against that empty local db, not against `sqld`). Its assembly
contains zero `hrana`/`http`/`remote`/`libsql://` strings; the connection-string builder exposes only
local knobs (`Mode`, `Cache`, `Vfs`, `EncryptionKey`…), no URL/auth-token. This confirms the spec's own
engine note: the Turso-Rust line is embedded/in-process only. **The OpenSpec's *primary* client choice is
not viable for self-hosted `sqld`** — it can only be a client to Turso Cloud or an embedded file, neither
of which is this design.

**Client 2 — `Nelknet.LibSQL.Data` 0.2.11 (the fallback) — connects remotely, but Dapper fails on two
bugs:**
1. **Parameter prefixing.** Nelknet matches SQL placeholders *literally* — a parameter must be named
   `@Name`, but Dapper names its parameters `Name` (no prefix). Every Dapper call with parameters throws
   `Missing value for SQL parameter @Name`. Raw ADO with `@`-prefixed names and positional `?` both work.
   *Fixable* with a ~30-line `DbConnection`/`DbCommand` decorator that prepends `@` to parameter names
   before execution (verified — the decorator made the parameterized `INSERT` succeed).
2. **`DbDataReader.GetFieldType` is broken (blocking).** On the remote/Hrana reader, `GetFieldType(i)`
   throws `Reader is closed` **unconditionally** — before *and* after `Read()` — even though `HasRows`,
   `GetName`, `GetValue`, `GetInt64`, `GetString` all work and rows come back correctly. Dapper calls
   `GetFieldType` in `GetColumnHash` at the start of *every* materialization, so **no Dapper `Query<T>`
   (or even `Query` dynamic) works at all**. This is not fixable by the parameter decorator; it would
   require wrapping the reader and *reimplementing column type inference* — i.e. a real shim, exactly what
   the OpenSpec set out to avoid. `Nelknet.LibSQL.Data` 0.2.11 is the latest published version.

**Reproduction** lived in a throwaway console project (Dapper + the two clients) against the local
`sqld` container; not committed. Container: `docker run -d -p 8080:8080 -e SQLD_NODE=primary
ghcr.io/tursodatabase/libsql-server:latest`.

### Phase 0 verdict

The OpenSpec's core premise — *"keep all our Dapper code, swap only the `IDbConnection` implementation,
no custom shim"* — **does not hold today** for self-hosted `sqld`:

- the **official** binding can't talk to `sqld` at all (embedded-only), and
- the **fallback** binding can talk to `sqld` but can't satisfy Dapper without a non-trivial
  reader-and-parameter shim (defeating the "no shim" non-goal).

Options from here (decision needed before investing more):
- **(A) Write the shim anyway.** Accept a small ADO shim over Nelknet (or straight over Hrana): fix
  `GetFieldType` by inferring types from values, plus the `@`-prefix normalizer. This is the s09 §2
  "custom `HttpDbConnection`" idea after all — the OpenSpec's "no shim" claim was optimistic. Effort is
  modest but it's now *our* code to maintain against a pre-1.0 provider / maintenance-mode engine.
- **(B) File/upstream the Nelknet `GetFieldType` bug** and wait — it's a genuine, small provider bug; a
  fix would make Nelknet + a tiny param decorator viable. Timeline not in our control.
- **(C) Drop libSQL for the cheap tier and keep Basic DTU SQL (~$5/mo).** Per s09 §9 this was already the
  pragmatic resting point; the spike strengthens it — the ~$4/mo saving costs us a bespoke shim over an
  unstable stack. The architectural-optionality argument for the seam still stands and is cheap to keep
  (the `IDbConnectionFactory` seam already exists) without adopting libSQL now.

**Recommendation: (C) for now**, keep the `IDbConnectionFactory` seam, and revisit libSQL if either the
Nelknet reader bug is fixed upstream **or** Turso ships a real server daemon with a working remote .NET
provider. The dialect-port work (§5) was never reached — no point until a client can drive `sqld`.

---

## 1. Motivation

- **Cost.** Basic DTU SQL is a flat ~$5/mo (see the SQL-tier change on `main`). A single ACA
  container that scales to zero + a Standard-SMB Azure Files share is plausibly **sub-$1/mo**
  at our single-user prototype volume. (Azure Files pricing detail lives in the cost thread /
  `spec/decisions.md`; NFS forces Premium SSD, so this design assumes **Standard HDD + SMB**.)
- **Keep the code we already wrote.** We have real investment in Dapper repositories, hand-written
  SQL, and DbUp migrations (`Orchestra.Data`). A rewrite to a bespoke REST API would throw that
  away. We want the *interaction layer to stay SQL*.
- **Two-way escape hatch.** If the transport seam is `IDbConnection`, then:
  - going **back** to managed SQL later = swap one factory registration, delete the overlay;
  - going **forward** to a scaled compute layer (multi-node, Raft, read replicas) = the callers
    never change, only the overlay's internals do. This is exactly how Neon/Turso/SurrealDB
    present a stable query surface over an evolving storage/compute backend.

## 2. The key seam: `IDbConnectionFactory`

Our data layer already funnels every query through one interface
(`src/Orchestra.Data/Data/DbConnectionFactory.cs`):

```csharp
public interface IDbConnectionFactory {
    IDbConnection CreateConnection();
    string ConnectionString { get; }
}
```

Dapper operates entirely against `IDbConnection` / `IDbCommand` / `IDataReader`. **If we ship a
custom ADO.NET provider whose `DbConnection` tunnels commands over HTTP**, Dapper's
`.Query<T>()` / `.Execute()` keep working unchanged — Dapper never learns it isn't talking to
SQL Server. That is the whole trick, and it's the difference between "keep our code" and
"rewrite the world."

So the work splits into two cleanly separable layers:

| Layer | What it is | Dialect-sensitive? |
|---|---|---|
| **Transport** | A `DbConnection` subclass that serializes `(sql, params)` to HTTP and rehydrates rows | **No** — it just ships SQL strings + reads back rows |
| **Dialect** | The SQL text itself (T-SQL vs SQLite vs libSQL) | **Yes** |

The transport is reusable regardless of backend. The dialect is where the real cost hides (see §5).

## 3. Proposed architecture (MVP)

```
┌──────────────┐        ┌──────────────┐
│  api (ACA)   │        │ processor(ACA)│
│  Dapper +    │        │  Dapper +     │
│  Http ADO    │        │  Http ADO     │
└──────┬───────┘        └──────┬───────┘
       │  HTTP (SQL-over-HTTP)  │
       └───────────┬────────────┘
                   ▼
        ┌────────────────────────┐
        │   orchestra-db (ACA)    │   ◀── SINGLE replica (maxReplicas: 1),
        │   .NET, owns the file   │        Single revision mode, scale-to-zero
        │   Microsoft.Data.Sqlite │
        │   + WAL                 │
        └───────────┬─────────────┘
                    │ SMB mount
                    ▼
        ┌────────────────────────┐
        │  Azure Files (Std HDD)  │   ◀── the .db / .db-wal lives here
        └────────────────────────┘
```

- **`orchestra-db`** is the only process that opens the file. Everyone else talks HTTP to it.
  This sidesteps the fatal flaw of mounting the SQLite file into *multiple* apps (SQLite locking
  is unreliable over SMB/NFS, and ACA rolling revisions would briefly double-write). Concurrency
  is resolved *in the service*, not on the share.
- **Single-writer is a feature for the MVP,** not a limitation: one process, WAL mode, an internal
  write queue / connection. No distributed consensus to build yet.
- **Scale-to-zero:** the service can idle at `minReplicas: 0` with an HTTP scaler; first query
  after idle pays a cold-start. Acceptable for our usage pattern (same tradeoff we already accept
  for `api`).

## 4. Prior art — we may not have to build much

This pattern is well-trodden. Before building, evaluate adopting one of these as the overlay:

- **Turso / libSQL (`sqld`)** — an open-source SQLite fork with a **native remote protocol over
  HTTP/WebSocket ("Hrana")** and a first-class model of "embedded SQLite that can also be a
  server." This is *almost exactly this spike*, already built, with a **.NET client**. Strongest
  candidate to adopt rather than reinvent.
- **rqlite** — distributed SQLite over an **HTTP API** with Raft. Gives the "scale later" story for
  free; write path goes through the leader (single-writer semantics preserved).
- **Cloudflare D1** — SQLite exposed over HTTP as a managed service. Proves the surface; not
  self-hostable on ACA, so a reference not an option.
- **PostgREST / Neon serverless driver / Supabase** — Postgres-over-HTTP. Relevant as the
  "forward to horizontally-scaled Postgres" endgame the user cited, but a bigger dialect jump
  from T-SQL than SQLite.
- **SurrealDB** — the "SQL-ish query language over a scalable compute layer" north star. Different
  query language (SurrealQL), so not a drop-in, but the *shape* (stable query surface, swappable
  storage/compute) is the model we're emulating.

**Recommendation:** spike **libSQL/`sqld`** first. If its .NET client + `IDbConnection` shim
covers Dapper, we get 80% of this design without writing a database.

## 5. The honest catch: dialect, not transport

"Keep all our Dapper + DbUp code" is true for the **transport**, but **not automatically for the
SQL text**. Our current code is T-SQL against SQL Server:

- **DbUp** uses `DbUp-SqlServer` and the migration scripts are T-SQL: `IDENTITY(1,1)`,
  `sys.tables` / `sys.indexes` probes, `GETUTCDATE()`, `NVARCHAR`, the `SchemaVersions` journal,
  `MERGE`-style upserts (see `DatabaseMigrator.cs`).
- A few repository queries likely use SQL Server idioms.

Against a **SQLite/libSQL** backend these need porting (autoincrement, `sqlite_master`,
`strftime('now')`, `TEXT`, `INSERT … ON CONFLICT`). So the real trade is:

| Backend behind the overlay | Code we keep | Cost | Work |
|---|---|---|---|
| **SQLite / libSQL** | Dapper mechanics; ~most queries | **Lowest** (file store) | **Port migrations + T-SQL-specific queries** |
| **SQL Server-compatible engine** | Everything, verbatim | No real savings (still paying for SQL) | ~None |

There's no free lunch: the savings come *from* SQLite, and SQLite is *why* the migrations need a
dialect pass. The transport seam is what makes that the **only** work — you don't also rewrite the
repositories, the DI, or the callers.

Mitigations to scope the dialect work:
- Our schema is tiny (Projects, Jobs, Tasks, JobEvents, Repos) — a handful of migration files.
- Use `DbUp`'s SQLite support (or libSQL's own migration story) and re-express the ~10 scripts once.
- Keep the `IDbConnectionFactory` seam so we can run the **old SQL Server path and the new overlay
  path side-by-side behind config** during migration and A/B correctness testing.

## 6. Transactions & protocol notes (the hard parts of "SQL over HTTP")

- **Statelessness vs transactions.** Raw request/response HTTP is stateless, but SQL transactions
  are stateful (`BEGIN … COMMIT` spanning calls). Options: (a) session tokens / sticky
  "connection" ids the overlay maps to a held SQLite transaction; (b) *batched* transactions —
  send a whole unit of work in one request (libSQL's Hrana does this). Our write patterns are
  mostly single-statement or small units, so (b) is likely enough for the MVP.
- **Result encoding.** JSON is simplest; a columnar/typed binary framing is faster later. Must
  round-trip our Dapper type handlers (`RegisterDapperTypeHandlers`) correctly — the ADO shim's
  `IDataReader` has to surface the same CLR types.
- **Parameterization stays server-side.** The shim ships parameters separately (never string-
  concatenated) so injection posture is unchanged.
- **Auth.** Managed-identity / Entra token on the HTTP call, same as our other ACA-to-ACA hops.

## 7. MVP scope (smallest thing that proves it)

1. Stand up `orchestra-db` ACA app: 1 replica, WAL SQLite on a Standard-SMB Azure Files mount.
2. Adopt or build the HTTP protocol (spike libSQL/`sqld` + its .NET client first).
3. Implement `HttpDbConnection : DbConnection` (or adapt the libSQL client) behind
   `IDbConnectionFactory`, feature-flagged against the existing SQL Server factory.
4. Port the ~10 DbUp scripts to the SQLite dialect; run both paths and diff results.
5. Point one low-risk read path at the overlay, verify Dapper works untouched, then widen.

**Explicitly out of scope for MVP:** horizontal scaling, read replicas, multi-writer, Raft. The
single-writer container *is* the MVP. The value is that the seam makes all of that additive later.

## 8. Risks / open questions

- Azure Files SMB durability + fsync semantics under SQLite WAL — validate no corruption on
  ACA replica restarts / revision swaps (single-writer removes the multi-writer risk, not the
  crash-consistency question).
- Cold-start latency after scale-to-zero on the DB tier — measure; may want `minReplicas: 1` if
  it's painful, which erodes the cost win vs Basic SQL.
- Does adopting libSQL's .NET client actually keep Dapper happy, or do we still need a thin ADO
  shim? (Prototype answers this fast.)
- Backup/restore story for the file (snapshot the share vs Litestream-style replication to Blob).

## 9. Recommendation

Worth a **time-boxed spike**, in this order: **(1)** try libSQL/`sqld` + .NET client behind our
`IDbConnectionFactory`; **(2)** if the shim holds, port the migrations and measure cost + cold
start. If either the dialect port or the cold-start economics disappoint, **Basic DTU SQL at
~$5/mo remains the pragmatic resting point** — this design's real payoff is architectural
optionality (cheap now, scalable later, callers never change), not the ~$4/mo it saves today.
