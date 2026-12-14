import type { Database } from "bun:sqlite";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync } from "node:fs";
import { type AddressInfo, connect, createServer, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BlobLock, LitestreamReplica, type AzureReplicaOptions } from "@orchestra/handoff/azure.ts";
import type { Handoff } from "@orchestra/handoff/handoff.ts";
import type { Db } from "../src/db.ts";
import { openReplicatedDb } from "../src/main.ts";

/**
 * The handover record with the real pieces (docs/architecture.md, "The handover record"): the wiring of a deploy
 * (main.ts, `openReplicatedDb`: `openSqliteFile`, the schema of orchestra-control, `SqliteDb`), the real `BlobLock`,
 * `LitestreamReplica` and Litestream 0.5.18 against Azurite. It needs ORCHESTRA_TEST_LITESTREAM=1,
 * ORCHESTRA_TEST_AZURITE (the blob address of Azurite, with the account), LITESTREAM_AZURE_ACCOUNT_KEY (the public key
 * of Azurite) and the `litestream` program of the image. `bun run scripts/handoff-litestream.ts` makes all that in
 * local Docker containers and runs this file. A port of sand's test/handoff-litestream.test.ts.
 *
 * The blob traffic of the in-process instances goes through a TCP forwarder of this test, thus a test can make the
 * blob store unreachable. The tests wait for log lines and for the promises of the library, not for time.
 */

const UPSTREAM = process.env.ORCHESTRA_TEST_AZURITE ?? "";
const enabled = process.env.ORCHESTRA_TEST_LITESTREAM === "1" && UPSTREAM !== "" && process.platform !== "win32";

/** A TCP forwarder to Azurite. `down()` closes each connection and refuses new ones (the blob store is unreachable). */
class Forwarder {
  private up = true;
  private readonly sockets = new Set<Socket>();
  private server: Server | null = null;

  async start(): Promise<string> {
    const target = new URL(UPSTREAM);
    this.server = createServer((client) => {
      if (!this.up) return client.destroy();
      const peer = connect(Number(target.port), target.hostname);
      for (const socket of [client, peer]) {
        this.sockets.add(socket);
        socket.on("error", () => {});
        socket.on("close", () => {
          this.sockets.delete(socket);
          client.destroy();
          peer.destroy();
        });
      }
      client.pipe(peer);
      peer.pipe(client);
    });
    const server = this.server;
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    return `http://127.0.0.1:${(server.address() as AddressInfo).port}${target.pathname}`;
  }

  down(): void {
    this.up = false;
    for (const socket of [...this.sockets]) socket.destroy();
  }

  restore(): void {
    this.up = true;
  }

  stop(): void {
    this.down();
    this.server?.close();
  }
}

const forwarder = new Forwarder();
let endpoint = "";
const logs: string[] = [];
const waiters: { text: string; resolve: () => void }[] = [];

function log(name: string, message: string): void {
  const line = `${name}: ${message}`;
  logs.push(line);
  console.log(line);
  for (const waiter of [...waiters]) {
    if (!line.includes(waiter.text)) continue;
    waiters.splice(waiters.indexOf(waiter), 1);
    waiter.resolve();
  }
}

/** Resolves on the next log line (from now on) that contains `text`. */
function logged(text: string): Promise<void> {
  return new Promise((resolve) => waiters.push({ text, resolve }));
}

let folder = 0;
/** A new blob folder: each test has its own lease, record and copy. */
const newPath = (name: string) => `handoff-${name}-${process.pid}-${++folder}`;

function options(path: string, via = endpoint): AzureReplicaOptions {
  return { account: "devstoreaccount1", container: "sqlite", path, endpoint: via, syncInterval: "1s" };
}

interface Copy {
  db: Db;
  handoff: Handoff<Database>;
}

/** One copy of orchestra-control's store, as main.ts opens it in a deploy, with the real lease and Litestream. */
function instance(name: string, path: string, extra: { acceptBehind?: number; checkMs?: number } = {}): Promise<Copy> {
  const dir = mkdtempSync(join(tmpdir(), `handoff-ls-${name}-`));
  return openReplicatedDb(join(dir, "orchestra.db"), {
    lock: new BlobLock(options(path)),
    replica: new LitestreamReplica(options(path)),
    leaseSeconds: 15,
    renewMs: 5_000,
    retryMs: 200,
    holdMs: 600_000,
    checkMs: extra.checkMs ?? 1_000_000,
    ...(extra.acceptBehind === undefined ? {} : { acceptBehind: extra.acceptBehind }),
    log: (message) => log(name, message),
  });
}

const TABLE = "CREATE TABLE IF NOT EXISTS t (v TEXT)";
const rows = async (db: Db) => (await db.all<{ v: string }>("SELECT v FROM t ORDER BY rowid")).map((row) => row.v);
const mark = async (db: Db) => (await db.get<{ epoch: number }>("SELECT epoch FROM handoff_position WHERE id = 1"))?.epoch ?? 0;
const refusals = () => logs.filter((line) => line.includes("BehindHandover")).length;

/** Write `values` through the store of orchestra-control: the last one in a transaction committed immediately before the stop. */
async function writeAndStop(copy: Copy, values: string[]): Promise<number> {
  await copy.db.exec(TABLE);
  for (const v of values.slice(0, -1)) await copy.db.run("INSERT INTO t VALUES (?)", v);
  await copy.db.tx((tx) => tx.run("INSERT INTO t VALUES (?)", values.at(-1)!));
  const start = performance.now();
  await copy.db.close();
  return performance.now() - start;
}

/** Become the writer, and check the rows and the mark of the restore. */
async function takeOver(copy: Copy, expected: string[], expectedMark: number): Promise<Db> {
  await copy.handoff.write();
  expect(await rows(copy.db)).toEqual(expected);
  expect(await mark(copy.db)).toBe(expectedMark);
  return copy.db;
}

describe.skipIf(!enabled)("the handover record with orchestra-control's store, Litestream 0.5.18 and Azurite", () => {
  beforeAll(async () => {
    endpoint = await forwarder.start();
  });
  afterAll(() => {
    forwarder.stop();
    const stops = logs.filter((line) => line.includes("stop took")).map((line) => Number(/stop took (\d+)/.exec(line)![1]));
    console.log(`summary: ${stops.length} stops with a last sync; ms min ${Math.min(...stops)}, max ${Math.max(...stops)}; ${refusals()} refusals in all`);
  });

  test("20 rollouts and back: each writer records, each next writer passes the check and has every row", async () => {
    const path = newPath("loop");
    const expected: string[] = [];
    let handovers = 0;
    let previous = await instance("a0", path);
    for (let round = 0; round < 40; round++) {
      const values = [`r${round}-1`, `r${round}-2`, `r${round}-tx`];
      expected.push(...values);
      await previous.handoff.write();
      const epoch = previous.handoff.epoch;
      const ms = await writeAndStop(previous, values);
      log("loop", `stop took ${Math.round(ms)} ms, epoch ${epoch}`);
      expect(await new BlobLock(options(path)).handover()).toBe(epoch);
      const next = await instance(round % 2 === 0 ? `b${round}` : `a${round}`, path);
      await takeOver(next, expected, epoch);
      expect(next.handoff.epoch).toBe(epoch + 1);
      handovers++;
      previous = next;
    }
    await previous.db.close();
    log("loop", `${handovers} handovers, ${refusals()} refusals`);
    expect(handovers).toBe(40);
    expect(refusals()).toBe(0);
  });

  test("the role request (check): the writer gives the role away with mark, sync and record", async () => {
    const path = newPath("request");
    const a = await instance("ra", path, { checkMs: 200 });
    await a.handoff.write();
    await a.db.exec(TABLE);
    await a.db.run("INSERT INTO t VALUES ('one')");
    await a.db.tx((tx) => tx.run("INSERT INTO t VALUES ('two')"));
    const epoch = a.handoff.epoch;

    const b = await instance("rb", path);
    // The first write of b finds the lease taken, asks for the role, and waits for it.
    await b.handoff.write();
    expect(await rows(b.db)).toEqual(["one", "two"]);
    expect(await mark(b.db)).toBe(epoch);
    expect(a.handoff.role).not.toBe("writer");
    expect(await new BlobLock(options(path)).handover()).toBe(epoch);
    await b.db.close();
    await a.db.close();
    expect(refusals()).toBe(0);
  });

  test("scale to zero: the last writer stops, a new process starts later from an empty disk", async () => {
    const path = newPath("zero");
    const first = await instance("z1", path);
    await first.handoff.write();
    // The first start has no record: no check.
    await writeAndStop(first, ["one", "tx"]);
    const second = await instance("z2", path);
    const db = await takeOver(second, ["one", "tx"], first.handoff.epoch);
    await db.run("INSERT INTO t VALUES ('three')");
    await db.close();
    const third = await instance("z3", path);
    await takeOver(third, ["one", "tx", "three"], second.handoff.epoch);
    await third.db.close();
    expect(refusals()).toBe(0);
  });

  test("kill -9 of the writer: no record change, the next writer starts after the lease ends", async () => {
    const path = newPath("kill");
    const a = await instance("ka", path);
    await a.handoff.write();
    await writeAndStop(a, ["clean-1", "clean-tx"]);
    const recorded = a.handoff.epoch;

    const dir = mkdtempSync(join(tmpdir(), "handoff-ls-child-"));
    const child = spawn(
      process.execPath,
      [join(import.meta.dir, "fixtures", "handoff-litestream-writer.ts"), endpoint, path, join(dir, "orchestra.db"), "crash-1", "crash-2"],
      { detached: true, stdio: ["ignore", "pipe", "inherit"] },
    );
    await new Promise<void>((resolve, reject) => {
      child.stdout!.on("data", (chunk: Buffer) => chunk.toString().includes("written") && resolve());
      child.on("exit", (code) => reject(new Error(`the writer process ended with ${code}`)));
    });
    // The process group: Bun and its Litestream child, as a crash of the container.
    process.kill(-child.pid!, "SIGKILL");
    expect(await new BlobLock(options(path)).handover()).toBe(recorded);

    const writer = logged("kb: this instance is the writer");
    const b = await instance("kb", path);
    await writer;
    await b.handoff.write();
    // The rows of the crashed writer that Litestream sent before the kill are there; the check passes on the older mark.
    const after = await rows(b.db);
    expect(after.slice(0, 2)).toEqual(["clean-1", "clean-tx"]);
    expect(await mark(b.db)).toBe(recorded);
    log("kill", `after the crash the next writer has ${after.length - 2} of 2 crash rows`);
    await b.db.close();
    expect(refusals()).toBe(0);
  });

  /**
   * The stop of a writer process at SIGTERM (as main.ts). `to: "process"`: the signal goes to the Bun
   * process only, as `docker stop` does to PID 1. `to: "group"`: the signal goes to each process, Bun and its Litestream
   * child, as Azure Container Apps does (Litestream logs "signal received" before the service starts its stop). The
   * fixture writes a row after the signal and waits for the test before its stop: for "group", the test waits until
   * Litestream has shut down, thus the stop always finds Litestream ended. The signal goes only when Litestream runs.
   */
  async function stopAtSigterm(name: string, to: "process" | "group") {
    const path = newPath(name);
    const dir = mkdtempSync(join(tmpdir(), "handoff-ls-term-"));
    const child = spawn(
      process.execPath,
      [join(import.meta.dir, "fixtures", "handoff-litestream-writer.ts"), endpoint, path, join(dir, "orchestra.db"), "before-1", "before-2"],
      { detached: true, stdio: ["pipe", "pipe", "pipe"], env: { ...process.env, HANDOFF_STOP_ON_SIGTERM: "1" } },
    );
    let output = "";
    const waits: { text: string; resolve: () => void }[] = [];
    const seen = (text: string) => new Promise<void>((resolve) => (output.includes(text) ? resolve() : waits.push({ text, resolve })));
    for (const stream of [child.stdout!, child.stderr!]) {
      stream.on("data", (chunk: Buffer) => {
        process.stdout.write(`${name}| ${chunk}`);
        output += chunk.toString();
        for (const wait of [...waits]) if (output.includes(wait.text)) waits.splice(waits.indexOf(wait), 1), wait.resolve();
      });
    }
    const exited = new Promise<number | null>((resolve) => child.on("exit", (code) => resolve(code)));
    await Promise.race([seen("written"), exited.then((code) => Promise.reject(new Error(`the writer process ended with ${code}`)))]);
    const epoch = Number(/written (\d+)/.exec(output)![1]);
    // Litestream runs (its signal handler is set before this line), as at a stop in production.
    await seen("control socket listening");
    process.kill(to === "group" ? -child.pid! : child.pid!, "SIGTERM");
    await seen("signalled");
    if (to === "group") await seen("litestream shut down");
    child.stdin!.write("go\n");
    expect(await exited).toBe(0);
    return { path, epoch, output };
  }

  test("SIGTERM to the Bun process only (docker stop): mark, last sync, record, release", async () => {
    const { path, epoch, output } = await stopAtSigterm("term-pid", "process");
    expect(output).toContain("child: the last sync is complete");
    expect(output).toContain("child: released the lease");
    expect(await new BlobLock(options(path)).handover()).toBe(epoch);
    const next = await instance("tp", path);
    await takeOver(next, ["before-1", "before-2", "after-signal"], epoch);
    await next.db.close();
  });

  test("SIGTERM to each process (Azure Container Apps): Litestream starts again, and the stop is complete", async () => {
    const { path, epoch, output } = await stopAtSigterm("term-group", "group");
    // The rows (also the row after the signal, when Litestream had ended already) are in the copy of the next writer.
    const next = await instance("tg", path);
    await takeOver(next, ["before-1", "before-2", "after-signal"], epoch);
    await next.db.close();
    expect(output).toContain("it starts again for the last sync");
    expect(output).not.toContain("the replication stopped");
    expect(output).not.toContain("the last sync failed");
    expect(output).toContain("child: the last sync is complete");
    expect(output).toContain("child: released the lease");
  });

  test("a record ahead of the copy is refused, the log names ORCHESTRA_DB_ACCEPT_BEHIND, and the escape accepts it", async () => {
    const path = newPath("escape");
    const a = await instance("ea", path);
    await a.handoff.write();
    await writeAndStop(a, ["one", "tx"]);
    // An operator-made record ahead of the copy: the lease holder writes it, as the library does.
    const lock = new BlobLock(options(path));
    expect(await lock.acquire(15)).toBe(true);
    await lock.recordHandover(99);
    await lock.release();
    expect(await new BlobLock(options(path)).handover()).toBe(99);

    const before = refusals();
    const refused = logged("eb: BehindHandover");
    const b = await instance("eb", path);
    await refused;
    expect(b.handoff.role).not.toBe("writer");
    expect(logs.filter((line) => line.startsWith("eb: BehindHandover")).at(-1)).toContain("(Orchestra: ORCHESTRA_DB_ACCEPT_BEHIND=99)");
    await b.db.close();
    expect(refusals()).toBeGreaterThan(before);

    const c = await instance("ec", path, { acceptBehind: 99 });
    await takeOver(c, ["one", "tx"], a.handoff.epoch);
    expect(await new BlobLock(options(path)).handover()).toBe(null);
    await c.db.close();
    expect(await new BlobLock(options(path)).handover()).toBe(c.handoff.epoch);
  });

  test("a record and no copy in the blob store is refused", async () => {
    const path = newPath("empty");
    const lock = new BlobLock(options(path));
    expect(await lock.acquire(15)).toBe(true);
    await lock.recordHandover(5);
    await lock.release();
    const refused = logged("e2: BehindHandover");
    const b = await instance("e2", path);
    await refused;
    expect(logs.some((line) => line.startsWith("e2:") && line.includes("the blob store has no copy"))).toBe(true);
    await b.db.close();
  });

  test("the blob store is unreachable at the stop: what Litestream and the library do", async () => {
    const path = newPath("down");
    const a = await instance("da", path);
    await a.handoff.write();
    await a.db.exec(TABLE);
    await a.db.run("INSERT INTO t VALUES ('synced')");
    const lock = new BlobLock(options(path));
    expect(await lock.handover()).toBe(null);
    await a.db.run("INSERT INTO t VALUES ('not synced')");
    forwarder.down();
    const start = performance.now();
    const stopped = logged("da: the last sync");
    await a.db.close();
    await stopped;
    const line = logs.filter((entry) => entry.startsWith("da: the last sync")).at(-1)!;
    log("down", `stop took ${Math.round(performance.now() - start)} ms with the blob store unreachable: ${line}`);
    forwarder.restore();
    // Whatever Litestream says, no record may claim the copy is complete.
    expect(await lock.handover()).toBe(null);
  });
});

test.skipIf(enabled)("the Litestream handoff test needs ORCHESTRA_TEST_LITESTREAM=1 (bun run scripts/handoff-litestream.ts)", () => {
  expect(existsSync(join(import.meta.dir, "..", "..", "..", "scripts", "handoff-litestream.ts"))).toBe(true);
});
