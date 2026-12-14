/**
 * TRIAL: a second `Db` (db.ts) on a remote SQLite database served over Hrana, the libSQL protocol: sqliteless
 * (github.com/nquandt/sqliteless), where the lease, the restore and Litestream run inside the database service, not in
 * this process. Selected by ORCHESTRA_DB_URL (config.ts); the default store stays SqliteDb.
 *
 * - The client is `@libsql/client/web` (HTTP and WebSocket only): no native module in the image. A `file:` URL is not
 *   supported by it; the default store covers a local file.
 * - `tx` is a Hrana interactive transaction (`client.transaction("write")`: BEGIN IMMEDIATE on the server). It is held
 *   across `await`, as SqliteDb's is; the server keeps one writer connection, so a slow `work` blocks the other writers.
 *   The mutex keeps the writes of this process one at a time, as in SqliteDb, so the server sees no busy wait from us.
 * - Values: integers come back as JS numbers (`intMode: "number"`; a value past 2^53-1 throws RangeError), a boolean
 *   argument is 1 or 0, `undefined` is NULL, a blob is an ArrayBuffer (bun:sqlite: Uint8Array; the schema has no blob).
 * - Rows are copied to plain objects: libSQL rows are array-like objects with the columns as extra properties.
 */
import { createClient, type Client, type InValue, type ResultSet, type Transaction } from "@libsql/client/web";
import { UnavailableError } from "@orchestra/handoff/handoff.ts";
import type { Db, Row, Tx } from "./db.ts";

export interface LibsqlSettings {
  /** http(s)://host/<db>/ (sqliteless: the database URL ending in /app/). */
  url: string;
  /** The bearer token of the database (sqliteless token mode); unset for an open local server. */
  authToken?: string;
}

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

const libsqlValue = (value: unknown): InValue => (value === undefined ? null : typeof value === "boolean" ? (value ? 1 : 0) : (value as InValue));

function rows<T>(result: ResultSet): T[] {
  const { columns } = result;
  return result.rows.map((row) => {
    const plain: Row = {};
    for (let i = 0; i < columns.length; i++) plain[columns[i]!] = row[i];
    return plain as T;
  });
}

/**
 * The database service is not there for a moment: a restart, a handover to a new revision, or a cold start behind the
 * ingress (502/503/504, a reset or refused connection, a closed stream). The libSQL client does not retry; the caller
 * gets UnavailableError (HTTP 503 with Retry-After, app.ts), as for a copy that is not the writer in SqliteDb.
 * Measured on a local sqliteless: a write that arrives after the write gate closes waits until quicSQL's shutdown
 * drain ends (10 s), then the connection resets.
 */
function unavailable(error: unknown): unknown {
  const e = error as { code?: unknown; message?: unknown; cause?: unknown } | null;
  const text = `${String(e?.code ?? "")} ${String(e?.message ?? "")}`;
  if (/ECONNRESET|ECONNREFUSED|ConnectionRefused|socket connection was closed|HTTP status 50[234]|STREAM_EXPIRED|stream .*closed/i.test(text)) {
    return new UnavailableError(`the database is not available now: ${String(e?.message ?? error)}`);
  }
  return error;
}

async function guard<T>(work: Promise<T>): Promise<T> {
  try {
    return await work;
  } catch (error) {
    throw unavailable(error);
  }
}

type Executor = Pick<Client, "execute"> | Pick<Transaction, "execute">;

function libsqlTx(target: Executor): Tx {
  const execute = (sql: string, params: unknown[]) => target.execute({ sql, args: params.map(libsqlValue) });
  return {
    async all<T>(sql: string, ...params: unknown[]) {
      return rows<T>(await execute(sql, params));
    },
    async get<T>(sql: string, ...params: unknown[]) {
      return rows<T>(await execute(sql, params))[0] ?? null;
    },
    async run(sql: string, ...params: unknown[]) {
      await execute(sql, params);
    },
  };
}

export class LibsqlDb implements Db {
  private readonly lock = new Mutex();

  constructor(private readonly client: Client) {}

  static open(settings: LibsqlSettings): LibsqlDb {
    return new LibsqlDb(createClient({ url: settings.url, ...(settings.authToken ? { authToken: settings.authToken } : {}), intMode: "number" }));
  }

  all<T>(sql: string, ...params: unknown[]) {
    return guard(libsqlTx(this.client).all<T>(sql, ...params));
  }
  get<T>(sql: string, ...params: unknown[]) {
    return guard(libsqlTx(this.client).get<T>(sql, ...params));
  }
  run(sql: string, ...params: unknown[]) {
    return guard(this.lock.run(() => libsqlTx(this.client).run(sql, ...params)));
  }

  /**
   * A commit that fails on the network (UnavailableError) may still have committed on the server: the client cannot
   * tell. A retry of the request is safe only where the write is idempotent (a client id), as for most Orchestra writes.
   */
  tx<T>(work: (tx: Tx) => Promise<T>): Promise<T> {
    return guard(this.lock.run(async () => {
      const transaction = await this.client.transaction("write");
      try {
        const result = await work(libsqlTx(transaction));
        await transaction.commit();
        return result;
      } catch (error) {
        try {
          await transaction.rollback();
        } catch {
          // The stream may be gone (a restart of the server); the server rolls back a closed stream itself.
        }
        throw error;
      } finally {
        transaction.close();
      }
    }));
  }

  /**
   * One statement (the callers, schema.ts and archive.ts, give one at a time). Not `executeMultiple`: quicSQL 0.6.0
   * answers a Hrana `sequence` that fails with "internal error" and no SQLite message, thus schema.ts could not see
   * "duplicate column name" on the second run of an ALTER TABLE.
   */
  async exec(statement: string): Promise<void> {
    await guard(this.lock.run(() => this.client.execute(statement)));
  }

  async close(): Promise<void> {
    this.client.close();
  }
}
