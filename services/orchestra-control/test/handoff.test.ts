// The default store of a deploy: SQLite with the handoff library (@orchestra/handoff), one writer that a lease selects.
// The lease and Litestream are substitutes here (the blob store is a folder); the sequence and the store are the real ones.
import { afterAll, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { Handoff, LeaseLost, type Lock, type Replica } from "@orchestra/handoff/handoff.ts";
import { createApp } from "../src/app.ts";
import { DevAuth } from "../src/auth.ts";
import { openSqliteFile, SqliteDb } from "../src/db.ts";
import { migrateSqlite } from "../src/schema.ts";
import { OrchestraStore } from "../src/store.ts";

const dir = mkdtempSync(join(tmpdir(), "orchestra-handoff-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

/** The blob store: the holder of the lease and the latest copy (a new file for each sync). */
class Blobs {
  holder: string | null = null;
  epoch = 0;
  copy: string | null = null;
  private syncs = 0;
  requests = 0;

  lock(name: string): Lock {
    return {
      acquire: async () => (this.holder === null || this.holder === name ? ((this.holder = name), true) : false),
      renew: async () => {
        if (this.holder !== name) throw new LeaseLost();
      },
      release: async () => {
        if (this.holder === name) this.holder = null;
      },
      nextEpoch: async () => ++this.epoch,
      request: async () => void this.requests++,
      requests: async () => String(this.requests),
    };
  }

  replica(): Replica<Database> {
    return {
      exists: async () => this.copy !== null,
      openReader: async () => new Database(this.copy!, { readonly: true, strict: true }),
      restore: async (path) => {
        mkdirSync(dirname(path), { recursive: true });
        for (const file of [path, `${path}-wal`, `${path}-shm`]) rmSync(file, { force: true });
        if (!this.copy) return;
        const copy = new Database(this.copy, { readonly: true });
        copy.exec(`VACUUM INTO '${path}'`);
        copy.close();
      },
      replicate: (path) => {
        let done!: () => void;
        const exited = new Promise<void>((resolve) => (done = resolve));
        return {
          exited,
          // The last sync: a consistent copy of the local file.
          stop: async () => {
            const copy = join(dir, `copy-${++this.syncs}.db`);
            const db = new Database(path);
            db.exec(`VACUUM INTO '${copy}'`);
            db.close();
            this.copy = copy;
            done();
          },
          kill: () => done(),
        };
      },
    };
  }
}

async function instance(blobs: Blobs, name: string, checkMs = 20) {
  const handoff = new Handoff<Database>({
    lock: blobs.lock(name),
    replica: blobs.replica(),
    path: join(dir, name, "orchestra.db"),
    openWriter: (path) => {
      const db = openSqliteFile(path);
      migrateSqlite(db);
      return db;
    },
    retryMs: 20,
    holdMs: 200,
    checkMs,
    log: () => {},
  });
  await handoff.start();
  const db = new SqliteDb({ read: () => handoff.read(), write: () => handoff.write(), close: () => handoff.close() });
  const handle = createApp({
    store: new OrchestraStore(db),
    auth: new DevAuth(),
    webConfig: { mode: "dev" },
    ready: () => ({ ready: handoff.ready, role: handoff.role }),
  });
  const call = async (method: string, path: string, body?: unknown) => {
    const response = await handle(
      new Request(`http://localhost${path}`, {
        method,
        headers: { authorization: "Bearer dev:alice", "content-type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
      }),
    );
    const text = await response.text();
    return { status: response.status, body: text ? JSON.parse(text) : null, retryAfter: response.headers.get("retry-after") };
  };
  return { handoff, db, call };
}

const until = async (check: () => boolean) => {
  for (let i = 0; i < 200 && !check(); i++) await Bun.sleep(10);
  expect(check()).toBe(true);
};

test("the writer makes the tables and writes; a second copy waits, then takes over with the data", async () => {
  const blobs = new Blobs();
  // A does not look for requests in this test (a long check time), so it keeps the role until it stops.
  const a = await instance(blobs, "a", 60_000);
  await until(() => a.handoff.role === "writer");
  expect(existsSync(join(dir, "a", "orchestra.db"))).toBe(true);
  expect(await a.call("GET", "/ready")).toMatchObject({ status: 200, body: { ready: true, role: "writer" } });
  const made = await a.call("POST", "/v1/projects", { name: "First", clientProjectId: "c-1" });
  expect(made.status).toBe(201);

  // A new revision while the old one holds the lease, before any sync: no copy to read, so it is not ready and a
  // request (it writes the user row) gets 503 with Retry-After. It also asks the writer for the role.
  const b = await instance(blobs, "b");
  expect(await b.call("GET", "/ready")).toMatchObject({ status: 503, body: { ready: false } });
  const refused = await b.call("GET", "/v1/projects");
  expect(refused).toMatchObject({ status: 503, body: { error: { code: "unavailable" } } });
  expect(refused.retryAfter).toBe("1");
  expect(blobs.requests).toBeGreaterThan(0);

  // The old revision stops: the last sync, then the lease goes. The new one restores the copy and is the writer.
  await a.handoff.release();
  await until(() => b.handoff.role === "writer");
  const list = await b.call("GET", "/v1/projects");
  expect(list.status).toBe(200);
  expect(JSON.stringify(list.body)).toContain("First");
  await a.db.close();
  await b.db.close();
});
