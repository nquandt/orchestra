// The 5.1.0 export-then-drop step (archive.ts): the rows go to the archive first, the count is checked, the step runs
// once. On SQLite and, with ORCHESTRA_TEST_POSTGRES, on PostgreSQL too.
import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { archiveName, DROPPED_TABLES, dropTable, dropUnusedTables, FolderArchive, migrationId, type ArchiveSink } from "../src/archive.ts";
import { PostgresDb, SqliteDb, type Db } from "../src/db.ts";
import { migrate } from "../src/schema.ts";

// The 5.0.0 statements of the three tables (they are no longer in schema.ts).
const OLD_TABLES = [
  `CREATE TABLE IF NOT EXISTS agent_intents (
    session_id TEXT NOT NULL, client_id TEXT NOT NULL, project_id TEXT NOT NULL, person_id TEXT NOT NULL,
    operation TEXT NOT NULL, payload_hash TEXT NOT NULL, status TEXT NOT NULL, result TEXT,
    error_code TEXT, error_message TEXT, created_at TEXT NOT NULL, completed_at TEXT,
    PRIMARY KEY (session_id, client_id))`,
  `CREATE INDEX IF NOT EXISTS agent_intents_project ON agent_intents (project_id, created_at, session_id)`,
  `CREATE TABLE IF NOT EXISTS lead_intents (
    session_id TEXT NOT NULL, client_id TEXT NOT NULL, project_id TEXT NOT NULL, person_id TEXT NOT NULL,
    operation TEXT NOT NULL, payload_hash TEXT NOT NULL, status TEXT NOT NULL, result TEXT,
    error_code TEXT, error_message TEXT, created_at TEXT NOT NULL, completed_at TEXT,
    PRIMARY KEY (session_id, client_id))`,
  `CREATE TABLE IF NOT EXISTS lead_item_receipts (
    session_id TEXT NOT NULL, item_id TEXT NOT NULL, handled_at TEXT NOT NULL, PRIMARY KEY (session_id, item_id))`,
];

/** A 5.0.0 store: the tables of today, the three old tables, and rows in two of them. */
async function oldStore(db: Db): Promise<void> {
  await migrate(db);
  for (const statement of OLD_TABLES) await db.exec(statement);
  for (const n of [1, 2, 3]) {
    await db.run(
      `INSERT INTO agent_intents (session_id, client_id, project_id, person_id, operation, payload_hash, status, result, error_code, error_message, created_at, completed_at)
       VALUES (?, ?, 'p1', 'u1', 'comment', 'h', 'done', NULL, NULL, NULL, '2026-01-01T00:00:00.000Z', NULL)`,
      "s1", `c${n}`,
    );
  }
  await db.run("INSERT INTO lead_item_receipts (session_id, item_id, handled_at) VALUES ('s1', 'i1', '2026-01-02T00:00:00.000Z')");
}

/** An archive in memory that counts its writes, and can lose a line (a bad export). */
class MemoryArchive implements ArchiveSink {
  readonly where = "memory://archive";
  readonly blobs = new Map<string, string>();
  puts = 0;
  constructor(private readonly loseLine = false) {}
  async put(name: string, text: string) {
    this.puts++;
    this.blobs.set(name, this.loseLine ? text.split("\n").slice(1).join("\n") : text);
  }
  async get(name: string) {
    return this.blobs.get(name) ?? null;
  }
}

async function exists(db: Db, table: string): Promise<boolean> {
  return db.dialect === "sqlite"
    ? (await db.get("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?", table)) !== null
    : (await db.get("SELECT table_name FROM information_schema.tables WHERE table_schema = current_schema() AND table_name = ?", table)) !== null;
}

const engines: [string, (() => Promise<Db>) | null][] = [
  ["sqlite", async () => SqliteDb.open(":memory:")],
  [
    "postgres",
    process.env.ORCHESTRA_TEST_POSTGRES
      ? async () => {
          const db = PostgresDb.open(process.env.ORCHESTRA_TEST_POSTGRES!);
          for (const table of [...DROPPED_TABLES, "migrations"]) await db.exec(`DROP TABLE IF EXISTS ${table}`);
          return db;
        }
      : null,
  ],
];

for (const [engine, open] of engines) {
  describe.skipIf(!open)(`export then drop (${engine})`, () => {
    test("exports each table's rows as JSON lines, checks the count, drops the table and records the step", async () => {
      const db = await open!();
      await oldStore(db);
      const archive = new MemoryArchive();
      const results = await dropUnusedTables(db, archive, { now: () => new Date("2026-12-05T00:00:00.000Z") });
      expect(results.map((r) => [r.table, r.outcome, r.rows])).toEqual([
        ["agent_intents", "dropped", 3],
        ["lead_intents", "dropped", 0],
        ["lead_item_receipts", "dropped", 1],
      ]);
      // One blob for each table and version; the empty table has an empty blob.
      expect([...archive.blobs.keys()].sort()).toEqual(["5.1.0/agent_intents.jsonl", "5.1.0/lead_intents.jsonl", "5.1.0/lead_item_receipts.jsonl"]);
      const lines = archive.blobs.get(archiveName("agent_intents"))!.trim().split("\n").map((line) => JSON.parse(line));
      expect(lines.map((row) => row.client_id).sort()).toEqual(["c1", "c2", "c3"]);
      expect(lines[0]).toMatchObject({ session_id: "s1", project_id: "p1", operation: "comment" });
      expect(archive.blobs.get(archiveName("lead_intents"))).toBe("");
      for (const table of DROPPED_TABLES) expect(await exists(db, table)).toBe(false);
      const step = await db.get<{ details: string; applied_at: string }>("SELECT details, applied_at FROM migrations WHERE id = ?", migrationId("agent_intents"));
      expect(JSON.parse(step!.details)).toEqual({ table: "agent_intents", rows: 3, archive: "memory://archive/5.1.0/agent_intents.jsonl" });
      expect(step!.applied_at).toBe("2026-12-05T00:00:00.000Z");
      await db.close();
    });

    test("runs once: a second run, and a later start (migrate again), change nothing", async () => {
      const db = await open!();
      await oldStore(db);
      const archive = new MemoryArchive();
      await dropUnusedTables(db, archive);
      expect(archive.puts).toBe(3);
      await migrate(db);
      expect((await dropUnusedTables(db, archive)).map((r) => r.outcome)).toEqual(["done", "done", "done"]);
      expect(archive.puts).toBe(3);
      // The schema of 5.1.0 does not make the tables again.
      for (const table of DROPPED_TABLES) expect(await exists(db, table)).toBe(false);
      await db.close();
    });

    test("a wrong count keeps the table and records nothing; the next run exports again", async () => {
      const db = await open!();
      await oldStore(db);
      await expect(dropTable(db, new MemoryArchive(true), "agent_intents")).rejects.toThrow("2 lines, not 3 rows; the table is kept");
      expect(await exists(db, "agent_intents")).toBe(true);
      expect((await db.get<{ n: number }>("SELECT COUNT(*) AS n FROM agent_intents"))!.n).toBe(3);
      expect(await db.get("SELECT id FROM migrations WHERE id = ?", migrationId("agent_intents"))).toBeNull();
      // An archive that fails to write: the same.
      const failing: ArchiveSink = { where: "x", put: async () => { throw new Error("network"); }, get: async () => null };
      await expect(dropTable(db, failing, "agent_intents")).rejects.toThrow("network");
      expect(await exists(db, "agent_intents")).toBe(true);
      const archive = new MemoryArchive();
      expect((await dropTable(db, archive, "agent_intents")).outcome).toBe("dropped");
      expect(await exists(db, "agent_intents")).toBe(false);
      await db.close();
    });

    test("no archive: the tables are kept and the step is not recorded; a new store records it with no export", async () => {
      const db = await open!();
      await oldStore(db);
      expect((await dropUnusedTables(db, null)).map((r) => [r.outcome, r.rows])).toEqual([["kept", 3], ["kept", 0], ["kept", 1]]);
      for (const table of DROPPED_TABLES) expect(await exists(db, table)).toBe(true);
      expect(await db.get("SELECT id FROM migrations")).toBeNull();
      await db.close();

      const fresh = await open!();
      if (fresh.dialect === "postgres") for (const table of [...DROPPED_TABLES, "migrations"]) await fresh.exec(`DROP TABLE IF EXISTS ${table}`);
      await migrate(fresh);
      const archive = new MemoryArchive();
      expect((await dropUnusedTables(fresh, archive)).map((r) => r.outcome)).toEqual(["absent", "absent", "absent"]);
      expect(archive.puts).toBe(0);
      expect((await fresh.all("SELECT id FROM migrations")).length).toBe(3);
      await fresh.close();
    });
  });
}

test("the folder archive writes one file for each table and version", async () => {
  const dir = mkdtempSync(join(tmpdir(), "orchestra-archive-"));
  try {
    const db = SqliteDb.open(":memory:");
    await oldStore(db);
    await dropUnusedTables(db, new FolderArchive(dir));
    expect(readFileSync(join(dir, "5.1.0", "lead_item_receipts.jsonl"), "utf8")).toBe(
      `${JSON.stringify({ session_id: "s1", item_id: "i1", handled_at: "2026-01-02T00:00:00.000Z" })}\n`,
    );
    await db.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
