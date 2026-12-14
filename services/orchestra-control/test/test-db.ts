/**
 * The database of a store test. Default: a new SQLite memory database (SqliteDb), as before.
 *
 * TRIAL, gated: with ORCHESTRA_TEST_SQLITELESS_URL (and ORCHESTRA_TEST_SQLITELESS_TOKEN when the server has auth), the
 * tests run on a remote database over Hrana (LibsqlDb, db-libsql.ts), e.g. a local sqliteless (Docker Compose + Azurite).
 * There is one remote database, thus each open first drops every table, index, view and trigger in it: a test must not
 * use two databases at the same time, and the test files must run one at a time (bun test does by default). Not in CI.
 */
import { LibsqlDb } from "../src/db-libsql.ts";
import { SqliteDb, type Db, type Tx } from "../src/db.ts";

const remoteUrl = process.env.ORCHESTRA_TEST_SQLITELESS_URL?.trim() || null;

/** A Db that waits for its reset before each call. */
class ResetFirst implements Db {
  constructor(private readonly db: Db, private readonly ready: Promise<void>) {}
  async all<T>(sql: string, ...params: unknown[]) {
    await this.ready;
    return this.db.all<T>(sql, ...params);
  }
  async get<T>(sql: string, ...params: unknown[]) {
    await this.ready;
    return this.db.get<T>(sql, ...params);
  }
  async run(sql: string, ...params: unknown[]) {
    await this.ready;
    return this.db.run(sql, ...params);
  }
  async tx<T>(work: (tx: Tx) => Promise<T>) {
    await this.ready;
    return this.db.tx(work);
  }
  async exec(statement: string) {
    await this.ready;
    return this.db.exec(statement);
  }
  async close() {
    await this.ready.catch(() => undefined);
    return this.db.close();
  }
}

async function dropAll(db: Db): Promise<void> {
  const objects = await db.all<{ type: string; name: string }>(
    "SELECT type, name FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' AND type IN ('table', 'view', 'trigger') ORDER BY type DESC",
  );
  for (const { type, name } of objects) await db.exec(`DROP ${type.toUpperCase()} IF EXISTS "${name.replaceAll('"', '""')}"`);
}

export const usesSqliteless = remoteUrl !== null;

export function openTestDb(): Db {
  if (!remoteUrl) return SqliteDb.open(":memory:");
  const token = process.env.ORCHESTRA_TEST_SQLITELESS_TOKEN?.trim();
  const db = LibsqlDb.open({ url: remoteUrl, ...(token ? { authToken: token } : {}) });
  return new ResetFirst(db, dropAll(db));
}
