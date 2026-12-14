/**
 * TRIAL benchmark, not a test: the latency of the store on a local SQLite file (SqliteDb, WAL) and on a remote database
 * over Hrana (LibsqlDb, sqliteless). Runs on an empty remote database: it drops every table first.
 *
 *   ORCHESTRA_TEST_SQLITELESS_URL=http://localhost:7775/app/ bun services/orchestra-control/test/sqliteless-bench.ts
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../src/app.ts";
import { DevAuth } from "../src/auth.ts";
import { SqliteDb, type Db } from "../src/db.ts";
import { migrate } from "../src/schema.ts";
import { OrchestraStore } from "../src/store.ts";
import { WorkStore } from "../src/work.ts";
import { openTestDb } from "./test-db.ts";

const url = process.env.ORCHESTRA_TEST_SQLITELESS_URL;
if (!url) throw new Error("set ORCHESTRA_TEST_SQLITELESS_URL");

const quantile = (values: number[], q: number) => [...values].sort((a, b) => a - b)[Math.min(values.length - 1, Math.floor(q * values.length))]!;

async function time(n: number, work: (i: number) => Promise<unknown>): Promise<{ p50: number; p95: number; mean: number }> {
  for (let i = 0; i < 10; i++) await work(-1 - i);
  const values: number[] = [];
  for (let i = 0; i < n; i++) {
    const start = performance.now();
    await work(i);
    values.push(performance.now() - start);
  }
  return { p50: quantile(values, 0.5), p95: quantile(values, 0.95), mean: values.reduce((a, b) => a + b, 0) / n };
}

async function measure(label: string, db: Db) {
  await migrate(db);
  const store = new OrchestraStore(db);
  const work = new WorkStore(db);
  const handle = createApp({ store, work, auth: new DevAuth(), webConfig: { mode: "dev" } });
  const call = async (method: string, path: string, body?: unknown) => {
    const response = await handle(new Request(`http://localhost${path}`, {
      method,
      headers: { authorization: "Bearer dev:alice", ...(body === undefined ? {} : { "content-type": "application/json" }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    }));
    if (response.status >= 300) throw new Error(`${method} ${path}: ${response.status} ${await response.text()}`);
    return response.json() as Promise<{ id: string }>;
  };
  const project = await call("POST", "/v1/projects", { name: "Bench", clientProjectId: `bench-${label}` });
  const ids: string[] = [];
  for (let i = 0; i < 50; i++) {
    ids.push((await call("POST", `/v1/projects/${project.id}/work`, { title: `item ${i}`, description: "seed", priority: i % 3, clientItemId: `seed-${i}`, dependencies: [] })).id);
  }
  const pick = (i: number) => ids[Math.abs(i) % ids.length]!;
  const results: Record<string, { p50: number; p95: number; mean: number }> = {};
  results["read: 1 SELECT by key"] = await time(300, (i) => db.get("SELECT * FROM work_items WHERE id = ?", pick(i)));
  results["write tx: SELECT + UPDATE + INSERT"] = await time(200, (i) => db.tx(async (tx) => {
    const item = await tx.get<{ version: number }>("SELECT version FROM work_items WHERE id = ?", pick(i));
    await tx.run("UPDATE work_items SET updated_at = ? WHERE id = ?", new Date().toISOString(), pick(i));
    await tx.run("INSERT INTO audit (id, at, actor, action, result, project_id, target, details) VALUES (?, ?, 'bench', 'bench', 'ok', ?, ?, '{}')",
      crypto.randomUUID(), new Date().toISOString(), project.id, String(item?.version));
  }));
  results["GET /v1/projects/:id/work (50 items)"] = await time(50, () => call("GET", `/v1/projects/${project.id}/work`));
  results["GET /v1/projects/:id/work/:itemId"] = await time(100, (i) => call("GET", `/v1/projects/${project.id}/work/${pick(i)}`));
  let n = 0;
  results["POST /v1/projects/:id/work"] = await time(50, () =>
    call("POST", `/v1/projects/${project.id}/work`, { title: "bench", description: "", priority: 0, clientItemId: `bench-${n++}`, dependencies: [] }));
  results["GET /v1/me"] = await time(100, () => call("GET", "/v1/me"));
  await db.close();
  return results;
}

const dir = mkdtempSync(join(tmpdir(), "orchestra-bench-"));
try {
  const local = await measure("local", SqliteDb.open(join(dir, "bench.db")));
  const remote = await measure("remote", openTestDb());
  const f = (v: number) => v.toFixed(2);
  console.log("| operation | file p50 ms | file p95 ms | sqliteless p50 ms | sqliteless p95 ms |");
  console.log("| --- | --- | --- | --- | --- |");
  for (const key of Object.keys(local)) {
    console.log(`| ${key} | ${f(local[key]!.p50)} | ${f(local[key]!.p95)} | ${f(remote[key]!.p50)} | ${f(remote[key]!.p95)} |`);
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}
