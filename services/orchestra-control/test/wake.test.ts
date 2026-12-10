// The wake pings to Sand (wake.ts) on a fake clock: at start, on activity after a quiet time, every interval while a
// person is active or a run is live, and nothing when idle (so the products scale to zero).
import { describe, expect, test } from "bun:test";
import { SqliteDb } from "../src/db.ts";
import { migrate } from "../src/schema.ts";
import { hasLiveDispatch, recordWake, Waker, wakeSettings } from "../src/wake.ts";

function fake(options: { runActive?: () => boolean | Promise<boolean>; status?: number; fail?: boolean } = {}) {
  let now = 1_000_000;
  const calls: string[] = [];
  const lines: string[] = [];
  const rounds: { at: Date; status: number | null }[] = [];
  const waker = new Waker({
    targets: [{ name: "sand", url: "https://sand.example/" }],
    now: () => now,
    log: (line) => lines.push(line),
    runActive: options.runActive,
    onRound: (results, at) => {
      rounds.push({ at, status: results[0]!.status });
    },
    fetch: async (url, init) => {
      calls.push(`${init.method} ${url}`);
      if (options.fail) throw new Error("connect refused");
      return new Response("ok", { status: options.status ?? 200 });
    },
  });
  return { waker, calls, lines, rounds, advance: (ms: number) => (now += ms) };
}

describe("wake schedule", () => {
  test("a ping to Sand's /healthz at start, logged, with no auth", async () => {
    const f = fake();
    const results = await f.waker.start();
    f.waker.stop();
    expect(f.calls).toEqual(["GET https://sand.example/healthz"]);
    expect(results).toEqual([{ name: "sand", status: 200, ms: 0, error: null }]);
    expect(f.lines).toEqual(["orchestra-control: wake (start): sand 200 in 0 ms"]);
    expect(f.rounds).toHaveLength(1);
  });

  test("activity after a quiet time pings at once; activity within the interval does not", async () => {
    const f = fake();
    await f.waker.round("start");
    f.advance(60_000);
    f.waker.activity();
    expect(f.calls).toHaveLength(1);
    f.advance(180_000); // 240 s after the last round
    f.waker.activity();
    await Bun.sleep(0);
    expect(f.calls).toHaveLength(2);
    expect(f.lines.at(-1)).toStartWith("orchestra-control: wake (activity)");
  });

  test("keepalive while a person is active (600 s), then nothing", async () => {
    const f = fake();
    expect(await f.waker.tick()).toBeNull(); // no activity yet
    f.waker.activity();
    await Bun.sleep(0);
    for (const _ of [1, 2]) {
      f.advance(240_000);
      expect(await f.waker.tick()).not.toBeNull();
    }
    f.advance(240_000); // 720 s after the activity
    expect(await f.waker.tick()).toBeNull();
    expect(f.calls).toHaveLength(3);
  });

  test("a live run keeps the pings on with no person; a store error counts as no run", async () => {
    let live = true;
    const f = fake({ runActive: () => live });
    for (const _ of [1, 2, 3, 4]) {
      f.advance(240_000);
      expect(await f.waker.tick()).not.toBeNull();
    }
    live = false;
    f.advance(240_000);
    expect(await f.waker.tick()).not.toBeNull(); // the last run activity is 240 s old
    f.advance(480_000);
    expect(await f.waker.tick()).toBeNull();
    const broken = fake({ runActive: () => { throw new Error("store"); } });
    expect(await broken.waker.tick()).toBeNull();
  });

  test("a failed ping is never an error: it is logged with its reason", async () => {
    const f = fake({ fail: true });
    expect(await f.waker.round("start")).toEqual([{ name: "sand", status: null, ms: 0, error: "connect refused" }]);
    expect(f.lines).toEqual(["orchestra-control: wake (start): sand connect refused in 0 ms"]);
  });

  test("one round at a time", async () => {
    const f = fake();
    const a = f.waker.round("start");
    const b = f.waker.round("activity");
    expect(a).toBe(b);
    await a;
    expect(f.calls).toHaveLength(1);
  });
});

describe("wake settings", () => {
  test("Sand's URL is the target; ORCHESTRA_WAKE=off and no URL turn the pings off", () => {
    expect(wakeSettings({ ORCHESTRA_SAND_URL: "https://sand.example" })).toEqual({
      targets: [{ name: "sand", url: "https://sand.example" }], intervalMs: 240_000, idleMs: 600_000, timeoutMs: 60_000, runMs: 1_800_000,
    });
    expect(wakeSettings({ ORCHESTRA_SAND_URL: "https://sand.example", ORCHESTRA_WAKE: "off" })).toBeNull();
    expect(wakeSettings({})).toBeNull();
    expect(wakeSettings({ ORCHESTRA_SAND_URL: "https://sand.example", ORCHESTRA_WAKE_INTERVAL_SECONDS: "30" })).toMatchObject({ intervalMs: 30_000 });
    expect(wakeSettings({ ORCHESTRA_SAND_URL: "https://sand.example", ORCHESTRA_WAKE_IDLE_SECONDS: "-1" })).toBe("ORCHESTRA_WAKE_IDLE_SECONDS must be a number of seconds, more than 0");
    expect(wakeSettings({ ORCHESTRA_SAND_URL: "ftp://sand.example" })).toBe("the URL of sand must be http or https");
  });
});

describe("wake state and live runs in the store", () => {
  test("wake_state keeps the last ping and the last answer; a live dispatch is requested or active and recent", async () => {
    const db = SqliteDb.open(":memory:");
    await migrate(db);
    await recordWake(db, [{ name: "sand", status: 200, ms: 5, error: null }], new Date("2026-12-05T10:00:00.000Z"));
    await recordWake(db, [{ name: "sand", status: null, ms: 5, error: "timeout" }], new Date("2026-12-05T10:04:00.000Z"));
    expect(await db.get("SELECT * FROM wake_state")).toEqual({
      product: "sand", last_ping_at: "2026-12-05T10:04:00.000Z", last_ok_at: "2026-12-05T10:00:00.000Z",
    });

    const now = new Date("2026-12-05T12:00:00.000Z");
    expect(await hasLiveDispatch(db, 1_800_000, now)).toBe(false);
    const insert = (id: string, state: string, updatedAt: string) => db.run(
      `INSERT INTO dispatches (id, project_id, item_id, state, result, tries, next_at, session_id, prompt_id, claim_number,
        requested_by, start_limit_ms, created_at, updated_at, version)
       VALUES (?, 'p', ?, ?, NULL, 1, NULL, NULL, NULL, NULL, 'u', 120000, ?, ?, 1)`,
      id, `item-${id}`, state, updatedAt, updatedAt,
    );
    await insert("d1", "settled", "2026-12-05T11:59:00.000Z");
    await insert("d2", "active", "2026-12-05T11:00:00.000Z");
    expect(await hasLiveDispatch(db, 1_800_000, now)).toBe(false);
    await insert("d3", "requested", "2026-12-05T11:45:00.000Z");
    expect(await hasLiveDispatch(db, 1_800_000, now)).toBe(true);
    await db.close();
  });
});
