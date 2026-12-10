/**
 * A small SQL layer: the same store code runs on SQLite (local and tests) and on PostgreSQL (deploy).
 *
 * A copy of the pattern of sand's session store (sand: src/control/sessions/db.ts), not an import: Orchestra code
 * must not import sand's src/ (test/boundary.test.ts). The rules are the same:
 * - Write the SQL with `?` for each parameter. The PostgreSQL engine changes `?` into `$1`, `$2`, ...
 * - Use only SQL that the two engines accept.
 * - Times are ISO 8601 text in UTC. JSON values are TEXT.
 */
import { Database } from "bun:sqlite";
import { SQL } from "bun";

export type Row = Record<string, unknown>;

export interface Tx {
  all<T = Row>(sql: string, ...params: unknown[]): Promise<T[]>;
  get<T = Row>(sql: string, ...params: unknown[]): Promise<T | null>;
  run(sql: string, ...params: unknown[]): Promise<void>;
}

export interface Db extends Tx {
  readonly dialect: "sqlite" | "postgres";
  /** Run `work` in one transaction. A throw rolls back all its changes. The writes go one at a time. */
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

export class SqliteDb implements Db {
  readonly dialect = "sqlite" as const;
  private readonly lock = new Mutex();

  constructor(private readonly source: SqliteSource) {}

  /** A file, or ":memory:" for a test. */
  static open(path: string): SqliteDb {
    const db = openSqliteFile(path);
    return new SqliteDb({ read: () => db, write: async () => db, close: () => db.close() });
  }

  async all<T>(sql: string, ...params: unknown[]) {
    return sqliteTx(this.source.read()).all<T>(sql, ...params);
  }
  async get<T>(sql: string, ...params: unknown[]) {
    return sqliteTx(this.source.read()).get<T>(sql, ...params);
  }
  run(sql: string, ...params: unknown[]) {
    return this.tx((tx) => tx.run(sql, ...params));
  }

  tx<T>(work: (tx: Tx) => Promise<T>): Promise<T> {
    return this.lock.run(async () => {
      const db = await this.source.write();
      db.exec("BEGIN IMMEDIATE");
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
    await this.lock.run(async () => (await this.source.write()).exec(statement));
  }

  async close(): Promise<void> {
    await this.source.close();
  }
}

/** Change `?` into `$n`. The SQL of the store has no `?` in a text value. */
export function numbered(sql: string): string {
  let n = 0;
  return sql.replace(/\?/g, () => `$${++n}`);
}

const pgValue = (value: unknown): unknown => (value === undefined ? null : value);

function pgTx(sql: SQL): Tx {
  const all = async <T>(text: string, ...params: unknown[]): Promise<T[]> =>
    (await sql.unsafe(numbered(text), params.map(pgValue) as never[])) as unknown as T[];
  return {
    all,
    async get<T>(text: string, ...params: unknown[]) {
      return ((await all<T>(text, ...params))[0] ?? null) as T | null;
    },
    async run(text: string, ...params: unknown[]) {
      await all(text, ...params);
    },
  };
}

export class PostgresDb implements Db {
  readonly dialect = "postgres" as const;
  private readonly lock = new Mutex();
  private readonly plain: Tx;

  constructor(private readonly sql: SQL) {
    this.plain = pgTx(sql);
  }

  static open(options: string | SQL.Options): PostgresDb {
    return new PostgresDb(new SQL(options as never));
  }

  all<T>(text: string, ...params: unknown[]) {
    return this.plain.all<T>(text, ...params);
  }
  get<T>(text: string, ...params: unknown[]) {
    return this.plain.get<T>(text, ...params);
  }
  run(text: string, ...params: unknown[]) {
    return this.plain.run(text, ...params);
  }

  /** The mutex makes the writes of one service copy go one at a time, as with SQLite. One copy runs (max replicas 1). */
  tx<T>(work: (tx: Tx) => Promise<T>): Promise<T> {
    return this.lock.run(() => this.sql.begin((tx) => work(pgTx(tx as unknown as SQL))) as Promise<T>);
  }

  async exec(statement: string): Promise<void> {
    await this.sql.unsafe(statement);
  }

  async close(): Promise<void> {
    await this.sql.close();
  }
}
