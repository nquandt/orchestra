// An existing SQLite store opens unchanged after the removal of the PostgreSQL store: the same tables, indexes and rows.
// The fixture is a store that the code of main made before the removal (fixtures/store-before-postgres-removal.sql).
import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDb } from "../src/main.ts";
import { SqliteDb } from "../src/db.ts";
import { migrate } from "../src/schema.ts";
import { OrchestraStore } from "../src/store.ts";
import { pullRequestsOf } from "../src/sand-pull-requests.ts";

const FIXTURE = readFileSync(join(import.meta.dir, "fixtures", "store-before-postgres-removal.sql"), "utf8");

interface Snapshot {
  objects: { type: string; name: string; sql: string | null }[];
  rows: Record<string, unknown[]>;
}

/** All rows of one query. The statement is finalized at once: else Windows keeps the file open after close. */
function all(db: Database, sql: string): unknown[] {
  const statement = db.prepare(sql);
  try {
    return statement.all();
  } finally {
    statement.finalize();
  }
}

/** The schema (each table and index with its SQL) and every row of every table. */
function snapshot(path: string): Snapshot {
  const db = new Database(path, { readonly: true });
  try {
    const objects = all(db, "SELECT type, name, sql FROM sqlite_master ORDER BY type, name") as Snapshot["objects"];
    const rows: Snapshot["rows"] = {};
    for (const { name } of objects.filter((o) => o.type === "table")) rows[name] = all(db, `SELECT * FROM "${name}" ORDER BY rowid`);
    return { objects, rows };
  } finally {
    db.close();
  }
}

test("a store made before the removal opens with this release with no change to its schema or rows", async () => {
  const dir = mkdtempSync(join(tmpdir(), "orchestra-existing-"));
  try {
    const path = join(dir, "orchestra.db");
    const old = new Database(path, { create: true, strict: true });
    old.run(FIXTURE);
    old.close();
    const before = snapshot(path);
    expect(before.objects.length).toBeGreaterThan(50);
    expect(before.rows.projects).toHaveLength(1);

    // The start of the service (main.ts) on the file: the pragmas and the schema statements of each start.
    const { db } = await openDb({ path, replica: null });
    const alice = { id: "alice", tenant: "t1", login: "alice@example.com" };
    const store = new OrchestraStore(db);
    const [project] = await store.listProjects(alice);
    expect(project).toMatchObject({ name: "Shop", role: "owner", version: 1 });
    // The INTEGER booleans read as before: a verified repository, a draft pull request, a draft that is not known.
    expect((await store.listProjectRepos(alice, project!.id)).map((repo) => [repo.repo, repo.verified, repo.defaultBranch])).toEqual([
      ["octo/shop", true, "main"],
      ["octo/docs", false, null],
    ]);
    expect((await db.tx((tx) => pullRequestsOf(tx, ["s1"]))).map((pr) => [pr.number, pr.draft])).toEqual([[7, true], [8, null]]);
    expect((await db.get<{ cursor: number }>("SELECT cursor FROM dispatch_event_cursor WHERE id = 1"))!.cursor).toBe(9007199254740991);
    await db.close();

    expect(snapshot(path)).toEqual(before);
    const check = new Database(path, { readonly: true });
    expect(all(check, "PRAGMA integrity_check")).toEqual([{ integrity_check: "ok" }]);
    check.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a new store has each table and index of the store before the removal, with the same SQL", async () => {
  const old = new Database(":memory:");
  old.run(FIXTURE);
  const before = all(old, "SELECT type, name, sql FROM sqlite_master ORDER BY type, name");
  old.close();
  const db = SqliteDb.open(":memory:");
  await migrate(db);
  const now = await db.all("SELECT type, name, sql FROM sqlite_master ORDER BY type, name");
  await db.close();
  expect(now).toEqual(expect.arrayContaining(before));
});
