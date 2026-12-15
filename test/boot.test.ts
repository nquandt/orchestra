// Boot test (orchestra-6.md section 11, BLD-3): start orchestra-control the way the image does (the same entry point,
// ORCHESTRA_PRODUCTION=1, Entra sign-in, a SQLite file, Sand's URL) on a 5.0.0 store, and check what a deploy of
// 5.1.0 must do at start: answer /healthz, /v1/version and /app/, ping Sand's /healthz, and export then drop the unused
// tables into the archive.
import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const ROOT = join(import.meta.dir, "..");

async function waitFor<T>(check: () => T | null | undefined | false, ms: number): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const value = check();
    if (value) return value;
    if (Date.now() > end) throw new Error("timed out");
    await Bun.sleep(50);
  }
}

test("the service boots as in production: health, version, web app, a wake ping to Sand, the export and drop", async () => {
  const dir = mkdtempSync(join(tmpdir(), "orchestra-boot-"));
  // A fake Sand: it records the pings; its other routes are not there.
  const pings: string[] = [];
  const sand = Bun.serve({
    port: 0,
    fetch(request) {
      const path = new URL(request.url).pathname;
      if (path === "/healthz") {
        pings.push(`${request.method} ${path} auth=${request.headers.has("authorization")}`);
        return Response.json({ ok: true });
      }
      return new Response("no", { status: 503 });
    },
  });
  // A 5.0.0 store with a row in an unused table.
  mkdirSync(join(dir, "data"));
  const old = new Database(join(dir, "data", "orchestra.db"), { create: true });
  old.exec("CREATE TABLE lead_item_receipts (session_id TEXT NOT NULL, item_id TEXT NOT NULL, handled_at TEXT NOT NULL, PRIMARY KEY (session_id, item_id))");
  old.exec("INSERT INTO lead_item_receipts VALUES ('s1', 'i1', '2026-01-01T00:00:00.000Z')");
  old.close();
  mkdirSync(join(dir, "web"));
  writeFileSync(join(dir, "web", "index.html"), "<!doctype html><title>Orchestra</title>");
  const free = Bun.serve({ port: 0, fetch: () => new Response() });
  const port = free.port;
  free.stop(true);

  const child = Bun.spawn(["bun", "services/orchestra-control/src/main.ts"], {
    cwd: ROOT,
    env: {
      PATH: process.env.PATH ?? "",
      HOME: process.env.HOME ?? dir,
      SYSTEMROOT: process.env.SYSTEMROOT ?? "",
      ORCHESTRA_PRODUCTION: "1",
      PORT: String(port),
      ORCHESTRA_ENTRA_TENANT_ID: "11111111-1111-1111-1111-111111111111",
      ORCHESTRA_ENTRA_CLIENT_ID: "22222222-2222-2222-2222-222222222222",
      ORCHESTRA_ALLOWED_USERS: JSON.stringify(["33333333-3333-3333-3333-333333333333"]),
      ORCHESTRA_DB: join(dir, "data", "orchestra.db"),
      ORCHESTRA_WEB_DIR: join(dir, "web"),
      ORCHESTRA_SAND_URL: `http://localhost:${sand.port}`,
      ORCHESTRA_SAND_SCOPE: "api://44444444-4444-4444-4444-444444444444/.default",
    },
    stdout: "pipe",
    stderr: "pipe",
  });
  let output = "";
  const read = async (stream: ReadableStream<Uint8Array>) => {
    const decoder = new TextDecoder();
    for await (const chunk of stream) output += decoder.decode(chunk);
  };
  void read(child.stdout);
  void read(child.stderr);
  try {
    const base = `http://localhost:${port}`;
    await waitFor(() => output.includes(`on http://localhost:${port}`), 20_000);
    const version = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")).version as string;
    expect(await (await fetch(`${base}/healthz`)).json()).toMatchObject({ ok: true, db: "ok", version });
    expect(await (await fetch(`${base}/v1/version`)).json()).toMatchObject({ version, api: 1 });
    const app = await fetch(`${base}/app/`);
    expect(app.status).toBe(200);
    expect(await app.text()).toContain("Orchestra");
    expect((await fetch(`${base}/v1/projects`)).status).toBe(401);

    // The wake ping at start: GET /healthz, no token, and its log line.
    await waitFor(() => output.includes("orchestra-control: wake (start): sand 200"), 10_000);
    expect(pings[0]).toBe("GET /healthz auth=false");
    // The export, then the drop: the archive folder next to the file.
    await waitFor(() => output.includes("table lead_item_receipts: 1 rows exported"), 10_000);
    expect(readFileSync(join(dir, "data", "archive", "5.1.0", "lead_item_receipts.jsonl"), "utf8")).toContain('"item_id":"i1"');
    expect(output).toContain("orchestra-control: reconcile (start)");
  } finally {
    // Open the store only after the child is gone: a child that still holds a write lock gives SQLITE_BUSY.
    child.kill("SIGTERM");
    await child.exited;
    sand.stop(true);
    const db = new Database(join(dir, "data", "orchestra.db"));
    const left = db.query("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'lead_item_receipts'").get();
    const wake = db.query("SELECT product, last_ok_at FROM wake_state").get() as { product: string; last_ok_at: string | null } | null;
    db.close();
    rmSync(dir, { recursive: true, force: true });
    expect(left).toBeNull();
    expect(wake?.product).toBe("sand");
    expect(wake?.last_ok_at).not.toBeNull();
  }
}, 60_000);
