// An existing SQLite store opens unchanged after the removal of the PostgreSQL store: the same tables, indexes and rows.
// The fixture is a store that the code of main made before the removal (fixtures/store-before-postgres-removal.sql).
import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDb, openReplicatedDb } from "../src/main.ts";
import type { Lock, Replica } from "@orchestra/handoff/handoff.ts";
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

test("with the handoff, the first handover of an existing store adds only the table handoff_position, with one row", async () => {
  const dir = mkdtempSync(join(tmpdir(), "orchestra-existing-handoff-"));
  try {
    const source = join(dir, "before.db");
    const old = new Database(source, { create: true, strict: true });
    old.run(FIXTURE);
    old.close();
    const before = snapshot(source);
    // The blob store has the existing store, and no handover record (a lock of an older version, no record methods).
    let remote: Uint8Array = readFileSync(source);
    let holder: string | null = null;
    const lock: Lock = {
      acquire: async () => (holder === null ? ((holder = "a"), true) : holder === "a"),
      renew: async () => {},
      release: async () => {
        holder = null;
      },
      nextEpoch: async () => 7,
      request: async () => {},
      requests: async () => "",
    };
    const replica: Replica<Database> = {
      exists: async () => true,
      openReader: async () => new Database(":memory:"),
      restore: async (path) => writeFileSync(path, remote),
      replicate: (path) => {
        let done!: () => void;
        const exited = new Promise<void>((resolve) => (done = resolve));
        return {
          exited,
          // The last sync sends the committed state of the file.
          stop: async () => {
            done();
            const db = new Database(path, { readonly: true });
            remote = db.serialize();
            db.close();
          },
          kill: () => done(),
        };
      },
    };
    const { db, handoff } = await openReplicatedDb(join(dir, "orchestra.db"), { lock, replica, retryMs: 5, renewMs: 60_000, checkMs: 1_000_000, holdMs: 60_000, log: () => {} });
    await handoff.write();
    await db.close();

    const after = join(dir, "after.db");
    writeFileSync(after, remote);
    const now = snapshot(after);
    expect(now.objects).toEqual(
      [...before.objects, { type: "table", name: "handoff_position", sql: "CREATE TABLE handoff_position (id INTEGER PRIMARY KEY CHECK (id = 1), epoch INTEGER NOT NULL)" }]
        .sort((x, y) => (x.type === y.type ? (x.name < y.name ? -1 : 1) : x.type < y.type ? -1 : 1)),
    );
    expect(now.rows).toEqual({ ...before.rows, handoff_position: [{ id: 1, epoch: 7 }] });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
