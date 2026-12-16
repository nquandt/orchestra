// Overview canvases: the routes under /v1/projects/{id}/canvases, their rights and limits, and the canvas metrics.
import { describe, expect, test } from "bun:test";
import { CANVAS_MAX_BYTES } from "@orchestra/orchestra-contract";
import { createApp } from "../src/app.ts";
import { DevAuth } from "../src/auth.ts";
import { bucketStart, CanvasMetrics } from "../src/canvas-metrics.ts";
import { migrate } from "../src/schema.ts";
import { OrchestraStore, type Caller } from "../src/store.ts";
import { openTestDb } from "./test-db.ts";

const doc = (name: string, fields: Record<string, unknown> = {}) => ({ kind: "orchestra.canvas", version: 1, name, markup: `<h1>${name}</h1>`, needs: ["threads"], ...fields });

async function setup() {
  const db = openTestDb();
  await migrate(db);
  const store = new OrchestraStore(db);
  const handle = createApp({ store, auth: new DevAuth(), webConfig: { mode: "dev" } });
  const call = async (method: string, path: string, who: string, body?: unknown) => {
    const headers: Record<string, string> = { authorization: `Bearer dev:${who}` };
    if (body !== undefined) headers["content-type"] = "application/json";
    const response = await handle(new Request(`http://localhost${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }));
    const text = await response.text();
    return { status: response.status, body: text ? JSON.parse(text) : null };
  };
  const project = (await call("POST", "/v1/projects", "alice", { name: "Shop" })).body.id as string;
  for (const [who, role] of [["bob", "member"], ["vera", "viewer"]] as const) {
    await call("GET", "/v1/me", who);
    await call("PUT", `/v1/projects/${project}/members/${who}%40dev.local`, "alice", { role });
  }
  await call("GET", "/v1/me", "mallory");
  const base = `/v1/projects/${project}/canvases`;
  return { db, call, project, base };
}

describe("canvas routes", () => {
  test("a person keeps up to 3 personal canvases; another person cannot see them", async () => {
    const { call, base } = await setup();
    const first = await call("POST", base, "bob", { document: doc("One") });
    expect(first).toMatchObject({ status: 201, body: { scope: "personal", ownerId: "bob", authorId: "bob", version: 1, trusted: true, name: "One" } });
    await call("POST", base, "bob", { document: doc("Two") });
    await call("POST", base, "bob", { document: doc("Three") });
    expect((await call("POST", base, "bob", { document: doc("Four") })).body.error.code).toBe("limit_reached");

    const list = await call("GET", base, "bob");
    expect(list.body.personal.map((c: { name: string }) => c.name)).toEqual(["One", "Two", "Three"]);
    expect(list.body.limits).toEqual({ personal: 3, templates: 20, bytes: CANVAS_MAX_BYTES });
    expect((await call("GET", base, "alice")).body.personal).toEqual([]);
    expect((await call("GET", `${base}/${first.body.id}`, "alice")).status).toBe(404);
    expect((await call("PUT", `${base}/${first.body.id}`, "alice", { document: doc("Mine"), expectedVersion: 1 })).status).toBe(404);
    expect((await call("DELETE", `${base}/${first.body.id}`, "alice")).status).toBe(404);
    // Not a member: the project does not exist for them.
    expect((await call("GET", base, "mallory")).status).toBe(404);
    expect((await call("POST", base, "mallory", { document: doc("x") })).status).toBe(404);
  });

  test("a viewer keeps personal canvases too; the same client id gives the same canvas", async () => {
    const { call, base } = await setup();
    const made = await call("POST", base, "vera", { document: doc("Look"), clientId: "c-1" });
    expect(made.status).toBe(201);
    const again = await call("POST", base, "vera", { document: doc("Look"), clientId: "c-1" });
    expect(again).toMatchObject({ status: 200, body: { id: made.body.id } });
  });

  test("documents are checked: size, kind, markup and script; a secret is refused", async () => {
    const { call, base } = await setup();
    const big = doc("Big", { markup: "x".repeat(CANVAS_MAX_BYTES) });
    const tooBig = await call("POST", base, "bob", { document: big });
    expect(tooBig.status).toBe(400);
    expect(tooBig.body.error.message).toContain("the limit is 65536");
    expect((await call("POST", base, "bob", { document: doc("S", { markup: "<script>alert(1)</script>" }) })).body.error.code).toBe("invalid_input");
    expect((await call("POST", base, "bob", { document: doc("S", { needs: ["secrets"] }) })).status).toBe(400);
    expect((await call("POST", base, "bob", { document: doc("S", { script: "import x from 'y';\nexport default {}" }) })).status).toBe(400);
    expect((await call("POST", base, "bob", { document: doc("token ghp_abcdefghijklmnopqrstuvwxyz1234") })).body.error.code).toBe("secret_detected");
    expect((await call("POST", base, "bob", { document: doc("x"), extra: 1 })).status).toBe(400);
  });

  test("a save makes a version; an old expectedVersion is a conflict; versions can be read", async () => {
    const { call, base } = await setup();
    const id = (await call("POST", base, "bob", { document: doc("v1") })).body.id;
    const saved = await call("PUT", `${base}/${id}`, "bob", { document: doc("v2"), expectedVersion: 1 });
    expect(saved).toMatchObject({ status: 200, body: { version: 2, name: "v2" } });
    expect((await call("PUT", `${base}/${id}`, "bob", { document: doc("v3"), expectedVersion: 1 })).body.error.code).toBe("version_conflict");
    const versions = await call("GET", `${base}/${id}/versions`, "bob");
    expect(versions.body.items.map((v: { version: number; name: string }) => [v.version, v.name])).toEqual([[2, "v2"], [1, "v1"]]);
    expect((await call("GET", `${base}/${id}/versions/1`, "bob")).body.document.name).toBe("v1");
    expect((await call("GET", `${base}/${id}/versions/9`, "bob")).status).toBe(404);
    expect((await call("GET", `${base}/${id}/versions`, "alice")).status).toBe(404);
  });

  test("an imported canvas, or a copy of a template by another person, needs the viewer's trust for each version", async () => {
    const { call, base } = await setup();
    const imported = await call("POST", base, "bob", { document: doc("File"), source: "import" });
    expect(imported.body).toMatchObject({ source: "import", trusted: false });
    expect((await call("POST", `${base}/${imported.body.id}/trust`, "bob", { version: 2 })).body.error.code).toBe("version_conflict");
    expect((await call("POST", `${base}/${imported.body.id}/trust`, "bob", { version: 1 })).body.trusted).toBe(true);
    expect((await call("GET", base, "bob")).body.personal[0].trusted).toBe(true);

    // Alice (owner) publishes her canvas; Bob copies it: the code is Alice's, so Bob is asked first.
    const mine = (await call("POST", base, "alice", { document: doc("Team") })).body.id;
    const template = await call("POST", `${base}/${mine}/publish`, "alice", {});
    expect(template).toMatchObject({ status: 201, body: { scope: "template", authorId: "alice", ownerId: "alice" } });
    const copy = await call("POST", base, "bob", { fromTemplateId: template.body.id });
    expect(copy.body).toMatchObject({ source: "template", authorId: "alice", ownerId: "bob", trusted: false, name: "Team" });
    // Bob reads the template itself, and his trust is per version.
    expect((await call("GET", `${base}/${template.body.id}`, "bob")).body).toMatchObject({ trusted: false, document: { name: "Team" } });
    // When Bob edits the copy in the code view, the code of the new version is his.
    expect((await call("PUT", `${base}/${copy.body.id}`, "bob", { document: doc("Team, mine"), expectedVersion: 1 })).body).toMatchObject({ authorId: "bob", trusted: true });
  });

  test("only a project owner publishes, deletes a template or sets the project default; choices fall back on delete", async () => {
    const { call, base } = await setup();
    const bobs = (await call("POST", base, "bob", { document: doc("Bob's") })).body.id;
    expect((await call("POST", `${base}/${bobs}/publish`, "bob", {})).body.error.code).toBe("forbidden");
    const alices = (await call("POST", base, "alice", { document: doc("Alice's") })).body.id;
    const template = (await call("POST", `${base}/${alices}/publish`, "alice", {})).body.id;
    expect((await call("PUT", `${base}/project-default`, "bob", { templateId: template })).body.error.code).toBe("forbidden");
    expect((await call("PUT", `${base}/project-default`, "alice", { templateId: template })).body).toEqual({ templateId: template });
    expect((await call("PUT", `${base}/project-default`, "alice", { templateId: bobs })).status).toBe(404);
    expect((await call("PUT", `${base}/${template}`, "alice", { document: doc("x"), expectedVersion: 1 })).body.error.code).toBe("forbidden");

    // Publishing again to the same template makes its next version.
    await call("PUT", `${base}/${alices}`, "alice", { document: doc("Alice's v2"), expectedVersion: 1 });
    expect((await call("POST", `${base}/${alices}/publish`, "alice", { templateId: template })).body).toMatchObject({ id: template, version: 2, name: "Alice's v2" });

    // Bob's choice: his own canvas as default, Alice's template as his pick.
    expect((await call("PUT", `${base}/choice`, "bob", { defaultCanvasId: bobs, templateId: template })).status).toBe(200);
    expect((await call("PUT", `${base}/choice`, "bob", { defaultCanvasId: alices, templateId: null })).status).toBe(404);
    expect((await call("PUT", `${base}/choice`, "bob", { defaultCanvasId: template, templateId: null })).status).toBe(400);
    let list = await call("GET", base, "bob");
    expect(list.body).toMatchObject({ choice: { defaultCanvasId: bobs, templateId: template }, projectDefaultTemplateId: template });
    expect(list.body.templates.map((t: { id: string }) => t.id)).toEqual([template]);
    expect(list.body.templates[0].document).toBeUndefined();

    expect((await call("DELETE", `${base}/${template}`, "bob")).body.error.code).toBe("forbidden");
    expect((await call("DELETE", `${base}/${template}`, "alice")).status).toBe(204);
    expect((await call("DELETE", `${base}/${bobs}`, "bob")).status).toBe(204);
    list = await call("GET", base, "bob");
    expect(list.body).toMatchObject({ choice: { defaultCanvasId: null, templateId: null }, projectDefaultTemplateId: null, templates: [] });
  });

  test("the state store: per person, at most 32 keys and 4 KiB a value; the built-in canvas has one too", async () => {
    const { call, base } = await setup();
    expect((await call("PUT", `${base}/builtin/state/lens`, "bob", { value: "all" })).status).toBe(204);
    expect((await call("GET", `${base}/builtin/state`, "bob")).body).toEqual({ values: { lens: "all" } });
    expect((await call("GET", `${base}/builtin/state`, "alice")).body).toEqual({ values: {} });
    expect((await call("PUT", `${base}/builtin/state/big`, "bob", { value: "x".repeat(5000) })).status).toBe(400);
    expect((await call("PUT", `${base}/builtin/state/bad%20key`, "bob", { value: 1 })).status).toBe(400);
    for (let i = 1; i < 32; i++) expect((await call("PUT", `${base}/builtin/state/k${i}`, "bob", { value: i })).status).toBe(204);
    expect((await call("PUT", `${base}/builtin/state/k32`, "bob", { value: 32 })).body.error.code).toBe("limit_reached");
    // An existing key can still change at the limit.
    expect((await call("PUT", `${base}/builtin/state/lens`, "bob", { value: "mine" })).status).toBe(204);
    // Another person's canvas: no state.
    const alices = (await call("POST", base, "alice", { document: doc("A") })).body.id;
    expect((await call("PUT", `${base}/${alices}/state/x`, "bob", { value: 1 })).status).toBe(404);
    expect((await call("GET", `${base}/builtin/state`, "mallory")).status).toBe(404);
  });

  test("the metrics routes read with the viewer's rights", async () => {
    const { call, project } = await setup();
    expect((await call("GET", `/v1/projects/${project}/work-history?days=7`, "vera")).status).toBe(200);
    expect((await call("GET", `/v1/projects/${project}/work-history?days=7`, "mallory")).status).toBe(404);
    expect((await call("GET", `/v1/projects/${project}/work-history?days=999`, "vera")).status).toBe(400);
    const metrics = await call("GET", `/v1/projects/${project}/metrics/completed-by-agent?days=14&bucket=week`, "vera");
    expect(metrics).toMatchObject({ status: 200, body: { bucket: "week", total: 0 } });
    expect((await call("GET", `/v1/projects/${project}/metrics/completed-by-agent`, "mallory")).status).toBe(404);
  });
});

describe("canvas metrics", () => {
  const now = new Date("2026-12-16T12:00:00.000Z"); // a Wednesday
  const caller: Caller = { id: "alice", tenant: "dev", login: "alice@dev.local" };

  async function seeded() {
    const db = openTestDb();
    await migrate(db);
    const store = new OrchestraStore(db);
    const { project } = await store.createProject(caller, { name: "Shop" });
    const item = async (id: string, title: string) => db.run(
      `INSERT INTO work_items (id, project_id, title, description, state, priority, created_at, updated_at, version, claim_number, returns, cause, client_item_id)
       VALUES (?, ?, ?, '', 'in_review', 0, '2026-12-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z', 1, 0, 0, 'created', ?)`,
      id, project.id, title, id,
    );
    const move = async (id: string, itemId: string, from: string | null, to: string, cause: string, at: string) => db.run(
      `INSERT INTO work_transitions (id, item_id, "from", "to", cause, actor, at) VALUES (?, ?, ?, ?, ?, 'system:orchestra-dispatch', ?)`,
      id, itemId, from, to, cause, at,
    );
    await item("w1", "Fix login");
    await item("w2", "Add search");
    await move("t1", "w1", null, "ready", "created", "2026-12-01T09:00:00.000Z");
    await move("t2", "w1", "in_progress", "in_review", "submitted", "2026-12-06T23:00:00.000Z"); // Sunday: the week of 30 November
    await move("t3", "w2", "in_progress", "in_review", "submitted", "2026-12-14T08:00:00.000Z"); // Monday
    await move("t4", "w2", "in_progress", "in_review", "person_reviewed_session", "2026-12-15T08:00:00.000Z"); // a person: not counted
    await move("t5", "w1", "in_progress", "in_review", "submitted", "2026-10-01T08:00:00.000Z"); // before the range
    return { metrics: new CanvasMetrics(db, () => now), projectId: project.id };
  }

  test("weeks start on Monday, UTC", () => {
    expect(bucketStart(new Date("2026-12-16T12:00:00Z"), "week").toISOString()).toBe("2026-12-14T00:00:00.000Z");
    expect(bucketStart(new Date("2026-12-13T23:59:00Z"), "week").toISOString()).toBe("2026-12-07T00:00:00.000Z");
    expect(bucketStart(new Date("2026-12-14T00:00:00Z"), "week").toISOString()).toBe("2026-12-14T00:00:00.000Z");
    expect(bucketStart(new Date("2026-12-16T12:00:00Z"), "day").toISOString()).toBe("2026-12-16T00:00:00.000Z");
  });

  test("completed by agent counts the submits of agent sessions, with the empty buckets", async () => {
    const { metrics, projectId } = await seeded();
    const weekly = await metrics.completedByAgent(caller, projectId, 21, "week");
    expect(weekly.buckets).toEqual([
      { start: "2026-11-23", count: 0 },
      { start: "2026-11-30", count: 1 },
      { start: "2026-12-07", count: 0 },
      { start: "2026-12-14", count: 1 },
    ]);
    expect(weekly.total).toBe(2);
    const daily = await metrics.completedByAgent(caller, projectId, 3, "day");
    expect(daily.buckets).toEqual([{ start: "2026-12-14", count: 1 }, { start: "2026-12-15", count: 0 }, { start: "2026-12-16", count: 0 }]);
    await expect(metrics.completedByAgent({ ...caller, id: "mallory" }, projectId, 3, "day")).rejects.toMatchObject({ code: "not_found" });
  });

  test("the work history lists the changes in the range, oldest first, with the item title", async () => {
    const { metrics, projectId } = await seeded();
    const history = await metrics.workHistory(caller, projectId, 30);
    expect(history.items.map((i) => [i.itemId, i.title, i.to, i.cause])).toEqual([
      ["w1", "Fix login", "ready", "created"],
      ["w1", "Fix login", "in_review", "submitted"],
      ["w2", "Add search", "in_review", "submitted"],
      ["w2", "Add search", "in_review", "person_reviewed_session"],
    ]);
    expect(history.truncated).toBe(false);
    expect(history.from).toBe("2026-11-16T12:00:00.000Z");
  });
});
