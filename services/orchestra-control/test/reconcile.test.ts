// Reconcile on wake and on read (reconcile.ts, app.ts): the item time-outs and the dispatches are checked at start
// and before a person reads the Inbox, work or dispatches, not only by a timer that stops while the service sleeps.
import { describe, expect, test } from "bun:test";
import { createApp } from "../src/app.ts";
import { DevAuth } from "../src/auth.ts";
import { SqliteDb } from "../src/db.ts";
import { Reconciler } from "../src/reconcile.ts";
import { migrate } from "../src/schema.ts";
import { OrchestraStore } from "../src/store.ts";
import { WorkStore } from "../src/work.ts";

function fakes(options: { sweep?: () => Promise<number>; reconcile?: () => Promise<boolean> } = {}) {
  let now = 0;
  const calls: string[] = [];
  const lines: string[] = [];
  let releaseSand!: (value: boolean) => void;
  const reconciler = new Reconciler({
    work: { sweep: async () => { calls.push("sweep"); return options.sweep ? options.sweep() : 0; } },
    dispatch: {
      reconcile: () => {
        calls.push("dispatches");
        return options.reconcile ? options.reconcile() : new Promise<boolean>((resolve) => (releaseSand = resolve));
      },
    },
    now: () => now,
    log: (line) => lines.push(line),
  });
  return { reconciler, calls, lines, advance: (ms: number) => (now += ms), sand: (complete = true) => releaseSand(complete) };
}

describe("Reconciler", () => {
  test("at start: the item time-outs and the dispatches, logged", async () => {
    const f = fakes({ sweep: async () => 2, reconcile: async () => true });
    await f.reconciler.start();
    expect(f.calls.sort()).toEqual(["dispatches", "sweep"]);
    expect(f.lines.sort()).toEqual([
      "orchestra-control: reconcile (start): 2 item time-outs applied",
      "orchestra-control: reconcile (start): dispatches checked",
    ]);
  });

  test("on read: the local sweep is awaited, Sand is not; at most once in 15 s", async () => {
    const f = fakes();
    await f.reconciler.read(); // returns while the Sand part still waits
    expect(f.calls).toEqual(["dispatches", "sweep"]);
    f.advance(5_000);
    await f.reconciler.read();
    expect(f.calls).toHaveLength(2);
    f.sand(false);
    await Bun.sleep(0);
    expect(f.lines).toEqual(["orchestra-control: reconcile (read): dispatches partly checked (Sand did not answer for each)"]);
    f.advance(15_000);
    await f.reconciler.read();
    expect(f.calls).toHaveLength(4);
  });

  test("a failure is logged, never given to the reader; a slow Sand pass is not started twice", async () => {
    const f = fakes({ sweep: async () => { throw new Error("db"); } });
    await f.reconciler.read();
    f.advance(20_000);
    await f.reconciler.read();
    expect(f.calls.filter((c) => c === "dispatches")).toHaveLength(1);
    expect(f.lines).toEqual([
      "orchestra-control: reconcile (read): the item sweep failed",
      "orchestra-control: reconcile (read): the item sweep failed",
    ]);
  });
});

describe("HTTP: reconcile on read and activity", () => {
  test("the Inbox, work and dispatch reads reconcile first; other routes do not; each person request is activity", async () => {
    const db = SqliteDb.open(":memory:");
    await migrate(db);
    const store = new OrchestraStore(db);
    const reads: string[] = [];
    const activity: string[] = [];
    const handle = createApp({
      store, work: new WorkStore(db), auth: new DevAuth(), webConfig: { mode: "dev" },
      onActivity: (caller) => activity.push(caller.id),
      beforeRead: async () => {
        reads.push("read");
        throw new Error("never seen by the reader");
      },
    });
    const call = (method: string, path: string, who?: string, body?: unknown) => handle(new Request(`http://localhost${path}`, {
      method,
      headers: { ...(who ? { authorization: `Bearer dev:${who}` } : {}), ...(body ? { "content-type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    }));
    const project = await (await call("POST", "/v1/projects", "alice", { name: "Shop", clientProjectId: "c1" })).json() as { id: string };
    expect(reads).toHaveLength(0);
    expect((await call("GET", "/v1/needs-you", "alice")).status).toBe(200);
    expect((await call("GET", `/v1/projects/${project.id}/work`, "alice")).status).toBe(200);
    expect((await call("GET", `/v1/projects/${project.id}/dispatches`, "alice")).status).toBe(200);
    expect(reads).toHaveLength(3);
    expect((await call("GET", "/v1/projects", "alice")).status).toBe(200);
    expect((await call("GET", "/v1/version")).status).toBe(200);
    expect((await call("GET", "/v1/needs-you")).status).toBe(401);
    expect(reads).toHaveLength(3);
    expect(activity).toEqual(["alice", "alice", "alice", "alice", "alice"]);
    await db.close();
  });
});
