// The default store of a deploy: SQLite with the handoff library (@orchestra/handoff), one writer that a lease selects.
// The lease and Litestream are substitutes here (the blob store is a folder); the sequence and the store are the real ones.
import { afterAll, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { LeaseLost, type Lock, type Replica } from "@orchestra/handoff/handoff.ts";
import { createApp } from "../src/app.ts";
import { DevAuth } from "../src/auth.ts";
import { SqliteDb, type SqliteSource } from "../src/db.ts";
import { openReplicatedDb } from "../src/main.ts";
import { OrchestraStore } from "../src/store.ts";

const dir = mkdtempSync(join(tmpdir(), "orchestra-handoff-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

let stores = 0;

/** The blob store: the holder of the lease and the latest copy (a new file for each sync). */
class Blobs {
  holder: string | null = null;
  epoch = 0;
  copy: string | null = null;
  syncs = 0;
  private readonly id = ++stores;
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
            const copy = join(dir, `copy-${this.id}-${++this.syncs}.db`);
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

function deferred<T = void>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => (resolve = done));
  return { promise, resolve };
}

function appFor(db: SqliteDb, ready: () => { ready: boolean; role: string }) {
  const handle = createApp({ store: new OrchestraStore(db), auth: new DevAuth(), webConfig: { mode: "dev" }, ready });
  return async (method: string, path: string, body?: unknown) => {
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
}

/** One copy of the service, with the wiring of a deploy (main.ts, openReplicatedDb) and substitutes for the blob store. */
async function instance(blobs: Blobs, name: string, checkMs = 20) {
  const waiters: { text: string; resolve: () => void }[] = [];
  const log = (message: string) => {
    for (const waiter of [...waiters]) {
      if (!message.includes(waiter.text)) continue;
      waiters.splice(waiters.indexOf(waiter), 1);
      waiter.resolve();
    }
  };
  /** Resolves on the next log line of the handoff that contains `text`. */
  const logged = (text: string) => {
    const wait = deferred();
    waiters.push({ text, resolve: wait.resolve });
    return wait.promise;
  };
  const { db, handoff } = await openReplicatedDb(join(dir, name, "orchestra.db"), {
    lock: blobs.lock(name),
    replica: blobs.replica(),
    retryMs: 20,
    holdMs: 200,
    checkMs,
    log,
  });
  const ready = () => ({ ready: handoff.ready, role: handoff.role });
  /** Resolves when this copy is the writer (an event of the handoff, not a poll). */
  const writer = () => new Promise<void>((resolve) => handoff.onWriter(resolve));
  return { handoff, db: db as SqliteDb, call: appFor(db as SqliteDb, ready), ready, logged, writer };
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

test("the wiring of a deploy gives the handoff the bun:sqlite Database: the write gate waits for a store transaction, then the writer refuses writes", async () => {
  const blobs = new Blobs();
  const a = await instance(blobs, "gate", 60_000);
  await a.writer();
  // The real Database, not a duck type: the default gate (closeSqliteGate) uses inTransaction and exec.
  expect(a.handoff.read()).toBeInstanceOf(Database);
  await a.db.exec("CREATE TABLE fence (v TEXT)");

  // A store transaction holds the database across await (SqliteDb.tx).
  const inTx = deferred();
  const go = deferred();
  const tx = a.db.tx(async (t) => {
    await t.run("INSERT INTO fence VALUES ('in flight')");
    inTx.resolve();
    await go.promise;
  });
  await inTx.promise;
  const waits = a.logged("the write gate waits for a write transaction to end");
  const released = a.handoff.release();
  await waits;
  // The last sync waits for the commit.
  expect(blobs.syncs).toBe(0);
  go.resolve();
  await tx;
  await released;

  expect(blobs.syncs).toBe(1);
  const copy = new Database(blobs.copy!, { readonly: true });
  expect(copy.query("SELECT v FROM fence").all()).toEqual([{ v: "in flight" }]);
  copy.close();
  expect(a.handoff.read().query("PRAGMA query_only").get()).toEqual({ query_only: 1 });
  // A request that writes gets the "not the writer" answer, and a read continues.
  const refused = await a.call("POST", "/v1/projects", { name: "Late", clientProjectId: "c-late" });
  expect(refused).toMatchObject({ status: 503, body: { error: { code: "unavailable" } } });
  expect(refused.retryAfter).toBe("1");
  expect(await a.db.get("SELECT count(*) AS n FROM fence")).toEqual({ n: 1 });
  await a.db.close();
});

test("a write that got the writer database just before the write gate gets 503, not a 500 from SQLite", async () => {
  const blobs = new Blobs();
  const a = await instance(blobs, "late", 60_000);
  await a.writer();
  // The window: handoff.write() gave the writer database, and the gate closes before BEGIN IMMEDIATE runs.
  const gateClosed = a.logged("the write gate is closed");
  const got = deferred();
  const source: SqliteSource = {
    read: () => a.handoff.read(),
    write: async () => {
      const db = await a.handoff.write();
      got.resolve();
      await gateClosed;
      return db;
    },
    close: () => {},
  };
  const call = appFor(new SqliteDb(source), a.ready);
  const pending = call("POST", "/v1/projects", { name: "Racing", clientProjectId: "c-race" });
  await got.promise;
  await a.handoff.release();
  const answer = await pending;
  expect(answer).toMatchObject({ status: 503, body: { error: { code: "unavailable" } } });
  expect(answer.retryAfter).toBe("1");
  await a.db.close();
});
