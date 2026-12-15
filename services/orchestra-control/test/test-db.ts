/**
 * The database of a store test. Default: a new SQLite memory database (SqliteDb), as before.
 *
 * With ORCHESTRA_TEST_SQLITELESS_URL (and ORCHESTRA_TEST_SQLITELESS_TOKEN when the server has auth), tests run on a
 * remote database over Hrana (LibsqlDb, db-libsql.ts), e.g. a local sqliteless (Docker Compose + Azurite). There is one
 * remote database, so each open drops every table, index, view and trigger in it: tests must use one database at a time
 * and test files run one at a time (Bun's default).
 */
import { LibsqlDb } from "../src/db-libsql.ts";
import { SqliteDb, type Db, type Statement, type Tx } from "../src/db.ts";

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
  async batch(statements: readonly Statement[]) {
    await this.ready;
    return this.db.batch(statements);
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
  // Not the tables of SQLite (sqlite_*) or of Litestream (_litestream_*: sqliteless replicates the database with it).
  const objects = await db.all<{ type: string; name: string }>(
    `SELECT type, name FROM sqlite_master
     WHERE name NOT LIKE 'sqlite\\_%' ESCAPE '\\' AND name NOT LIKE '\\_litestream\\_%' ESCAPE '\\'
       AND type IN ('table', 'view', 'trigger') ORDER BY type DESC`,
  );
  // One batch: one round trip and one commit, not one for each object.
  await db.batch(objects.map(({ type, name }) => ({ sql: `DROP ${type.toUpperCase()} IF EXISTS "${name.replaceAll('"', '""')}"` })));
}

export const usesSqliteless = remoteUrl !== null;

export function openTestDb(): Db {
  if (!remoteUrl) return SqliteDb.open(":memory:");
  const token = process.env.ORCHESTRA_TEST_SQLITELESS_TOKEN?.trim();
  const db = LibsqlDb.open({ url: remoteUrl, ...(token ? { authToken: token } : {}) });
  return new ResetFirst(db, dropAll(db));
}
