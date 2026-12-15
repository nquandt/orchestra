/**
 * A small SQL layer on SQLite (bun:sqlite), the default store of Orchestra. The second store, LibsqlDb (db-libsql.ts),
 * has the same interface on a remote SQLite database (sqliteless, over Hrana). The PostgreSQL store was removed.
 *
 * A copy of the pattern of sand's store (sand: src/control/store.ts), not an import: Orchestra code must not import
 * sand's src/ (test/boundary.test.ts). The rules:
 * - Write the SQL with `?` for each parameter.
 * - Times are ISO 8601 text in UTC. JSON values are TEXT. A boolean is an INTEGER, 1 or 0.
 */
import { Database } from "bun:sqlite";
import { UnavailableError } from "@orchestra/handoff/handoff.ts";

export type Row = Record<string, unknown>;

export interface Statement {
  sql: string;
  params?: readonly unknown[];
}

export interface Tx {
  all<T = Row>(sql: string, ...params: unknown[]): Promise<T[]>;
  get<T = Row>(sql: string, ...params: unknown[]): Promise<T | null>;
  run(sql: string, ...params: unknown[]): Promise<void>;
  /**
   * Run write statements in order, in this transaction (Db: in a transaction of their own). On a remote store this is
   * one round trip for all of them; use it where a change has more than one write and no read between them.
   */
  batch(statements: readonly Statement[]): Promise<void>;
}

export interface Db extends Tx {
  /** Run `work` in one transaction. A throw rolls back all its changes. */
  tx<T>(work: (tx: Tx) => Promise<T>): Promise<T>;
  /** Run a statement with no parameters (the schema). */
  exec(statement: string): Promise<void>;
  close(): Promise<void>;
}

/** Let only one async task at a time use a resource. */
class Mutex {
  private tail: Promise<void> = Promise.resolve();
  async run<T>(work: () => Promise<T>): Promise<T> {
    const before = this.tail;
    let release!: () => void;
    this.tail = new Promise((resolve) => (release = resolve));
    await before;
    try {
      return await work();
    } finally {
      release();
    }
  }
}

const sqliteValue = (value: unknown): unknown => (value === undefined ? null : typeof value === "boolean" ? (value ? 1 : 0) : value);

function sqliteTx(db: Database): Tx {
  return {
    async all<T>(sql: string, ...params: unknown[]) {
      return db.query(sql).all(...(params.map(sqliteValue) as never[])) as T[];
    },
    async get<T>(sql: string, ...params: unknown[]) {
      return (db.query(sql).get(...(params.map(sqliteValue) as never[])) as T | null) ?? null;
    },
    async run(sql: string, ...params: unknown[]) {
      db.query(sql).run(...(params.map(sqliteValue) as never[]));
    },
    async batch(statements) {
      // `run`, not the statement cache of `query`: a batch holds one-time statements, as the schema (schema.ts). With the
      // cache, the file stayed open after close on Windows (EBUSY on its removal, test/sqlite-existing.test.ts).
      for (const { sql, params = [] } of statements) db.run(sql, params.map(sqliteValue) as never[]);
    },
  };
}

/**
 * Where the SQLite connections come from. A plain file has one connection for both. With the handoff library
 * (@orchestra/handoff, main.ts), reads use the writer's file or, on a copy that is not the writer, the read-only copy in
 * Blob Storage; a write waits a short time for the writer role, else it throws UnavailableError (HTTP 503, app.ts).
 * The same shape as sand's DatabaseSource (sand: src/control/store.ts).
 */
export interface SqliteSource {
  read(): Database;
  write(): Promise<Database>;
  close(): Promise<void> | void;
}

/** Open a SQLite file to write, with the pragmas that Litestream recommends (as sand: src/control/store.ts). */
export function openSqliteFile(path: string): Database {
  const db = new Database(path, { create: true, strict: true });
  // Litestream locks the file for a short time at a checkpoint. A write must wait, not fail.
  db.exec("PRAGMA busy_timeout = 5000");
  db.exec("PRAGMA journal_mode = WAL");
  // Safe in WAL mode, and it decreases the disk syncs.
  db.exec("PRAGMA synchronous = NORMAL");
  db.exec("PRAGMA foreign_keys = ON");
  return db;
}

/**
 * The write gate of the handoff (@orchestra/handoff, closeSqliteGate) sets `PRAGMA query_only` on the writer before its
 * last sync. A write that starts after that time gets SQLITE_READONLY from SQLite. It is the same case as a write on a
 * copy that is not the writer, thus the caller gets UnavailableError (HTTP 503 with Retry-After, app.ts), not a 500.
 */
function notWriter(error: unknown): unknown {
  return (error as { code?: unknown } | null)?.code === "SQLITE_READONLY" ? new UnavailableError("this instance is not the writer now") : error;
}

/** Run `work`; change a SQLITE_READONLY error to UnavailableError (notWriter). */
async function writerOnly<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    throw notWriter(error);
  }
}

export class SqliteDb implements Db {
  private readonly lock = new Mutex();

  constructor(private readonly source: SqliteSource) {}

  /** A file, or ":memory:" for a test. */
  static open(path: string): SqliteDb {
    const db = openSqliteFile(path);
    return new SqliteDb({ read: () => db, write: async () => db, close: () => db.close() });
  }

  async all<T>(sql: string, ...params: unknown[]) {
    return writerOnly(() => sqliteTx(this.source.read()).all<T>(sql, ...params));
  }
  async get<T>(sql: string, ...params: unknown[]) {
    return writerOnly(() => sqliteTx(this.source.read()).get<T>(sql, ...params));
  }
  run(sql: string, ...params: unknown[]) {
    return this.tx((tx) => tx.run(sql, ...params));
  }
  batch(statements: readonly Statement[]): Promise<void> {
    return this.tx((tx) => tx.batch(statements));
  }

  tx<T>(work: (tx: Tx) => Promise<T>): Promise<T> {
    return this.lock.run(async () => {
      const db = await this.source.write();
      // After the write gate of the handoff, BEGIN IMMEDIATE fails at once with SQLITE_READONLY (notWriter).
      try {
        db.exec("BEGIN IMMEDIATE");
      } catch (error) {
        throw notWriter(error);
      }
      try {
        const result = await work(sqliteTx(db));
        db.exec("COMMIT");
        return result;
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    });
  }

  async exec(statement: string): Promise<void> {
    await this.lock.run(() => writerOnly(async () => (await this.source.write()).exec(statement)));
  }

  async close(): Promise<void> {
    await this.source.close();
  }
}
