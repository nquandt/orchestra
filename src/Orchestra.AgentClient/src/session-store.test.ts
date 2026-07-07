import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { SessionStore } from "./session-store.js";

describe("SessionStore", () => {
  test("creates session dir with meta, log, and events files", () => {
    const root = join(tmpdir(), `orca-sessions-test-${Date.now()}`);
    const store = new SessionStore({ cwd: "/tmp", mode: "interactive", sessionsRoot: root });
    expect(existsSync(store.dir)).toBe(true);
    expect(existsSync(join(store.dir, "meta.json"))).toBe(true);
    expect(existsSync(join(store.dir, "session.log"))).toBe(true);
    store.log("info", "hello");
    store.appendEvent({ type: "harness.started", model: "openai/gpt", promptLength: 0, timestamp: 1 });
    store.finalize({ messages: [], status: "idle", currentTurnId: 0 }, "stopped");
    expect(existsSync(join(store.dir, "events.jsonl"))).toBe(true);
    expect(existsSync(join(store.dir, "transcript.json"))).toBe(true);
    const meta = JSON.parse(readFileSync(join(store.dir, "meta.json"), "utf8"));
    expect(meta.status).toBe("stopped");
    rmSync(root, { recursive: true, force: true });
  });
});
