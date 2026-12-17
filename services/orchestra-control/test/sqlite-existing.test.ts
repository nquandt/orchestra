// An existing SQLite store migrates additively: projects.kind defaults old rows to `project` and keeps the existing data.
// lead_threads is made again once (thread kinds: a nullable work_item_id); its rows stay, each one a `work` thread.
// The fixture is a store that the code of main made before the PostgreSQL store was removed.

import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDb, openReplicatedDb } from "../src/main.ts";
import type { Lock, Replica } from "@orchestra/handoff/handoff.ts";
import { openTestDb } from "./test-db.ts";
import { migrate, migrateSqlite } from "../src/schema.ts";
import { OrchestraStore } from "../src/store.ts";
import { pullRequestsOf } from "../src/sand-pull-requests.ts";

const FIXTURE = readFileSync(join(import.meta.dir, "fixtures", "store-before-postgres-removal.sql"), "utf8");

interface Snapshot {
  objects: { type: string; name: string; sql: string | null }[];
  rows: Record<string, unknown[]>;
}

/** All rows of one query. The statement is finalized at once: else Windows keeps the file open after close. */
function all(db: Database, sql: string): unknown[] {
  const statement = db.prepare(sql);
  try {
    return statement.all();
  } finally {
    statement.finalize();
  }
}

/** New since the fixture: recorded-work pull requests, work labels and links, person comments, preferences, and canvas objects. */
const isRecordedWork = ({ name }: { name: string }) =>
  name === "work_submission_pull_requests" || name === "sqlite_autoindex_work_submission_pull_requests_1"
    || name === "work_labels" || name === "work_item_labels" || name.startsWith("work_labels_") || name.startsWith("work_item_labels_")
    || name === "sqlite_autoindex_work_labels_1" || name === "sqlite_autoindex_work_labels_2" || name === "sqlite_autoindex_work_item_labels_1"
    || name === "person_work_comments" || name === "person_work_comments_item" || name.startsWith("sqlite_autoindex_person_work_comments_")
    // The preferences of a person and project lead defaults are new since the fixture.
    || name === "person_preferences" || name === "sqlite_autoindex_person_preferences_1"
    || name === "project_lead_defaults" || name === "sqlite_autoindex_project_lead_defaults_1"
    || name.startsWith("canvas") || name.startsWith("sqlite_autoindex_canvas")
    // The context of a canvas thread of the lead (canvas-lead.ts).
    || name.startsWith("lead_thread_contexts") || name === "sqlite_autoindex_lead_thread_contexts_1"
    // The team agent of a project (project-agents.ts).
    || name === "project_agents" || name === "sqlite_autoindex_project_agents_1";

/** Compare legacy rows after removing only the nullable work-item columns added by G2. */
function withoutWorkItemAssignees(row: unknown): unknown {
  if (!row || typeof row !== "object" || Array.isArray(row)) return row;
  const copy: Record<string, unknown> = { ...row };
  delete copy.sponsor_user_id;
  delete copy.agent_assignee;
  return copy;
}

function unchangedRows(rows: Snapshot["rows"], excluded: readonly string[]): Record<string, unknown[]> {
  return Object.fromEntries(Object.entries(rows)
    .filter(([name]) => !excluded.includes(name) && !isRecordedWork({ name }))
    .map(([name, values]) => [name, name === "work_items" ? values.map(withoutWorkItemAssignees) : values]));
}


/** A thread row without the columns added later: visibility, kind and Sand thinking. */
function withoutThreadVisibility(row: unknown): unknown {
  if (!row || typeof row !== "object" || Array.isArray(row)) return row;
  const copy: Record<string, unknown> = { ...row };
  delete copy.visibility;
  delete copy.kind;
  delete copy.thinking;
  return copy;
}
/**
 * The canvas objects: seven tables (with canvas_proposals), three indexes, and the seven indexes of their keys; and
 * lead_thread_contexts with its index and the index of its key.
 */
const CANVAS_OBJECTS = 20;

/** The schema (each table and index with its SQL) and every row of every table. */
function snapshot(path: string): Snapshot {
  const db = new Database(path, { readonly: true });
  try {
    const objects = all(db, "SELECT type, name, sql FROM sqlite_master ORDER BY type, name") as Snapshot["objects"];
    const rows: Snapshot["rows"] = {};
    for (const { name } of objects.filter((o) => o.type === "table")) rows[name] = all(db, `SELECT * FROM "${name}" ORDER BY rowid`);
    return { objects, rows };
  } finally {
    db.close();
  }
}

/** A projects row without the columns added since the fixture: kind, tracking_mode and key. */
function withoutProjectKind(row: unknown): unknown {
  if (!row || typeof row !== "object" || Array.isArray(row) || !("kind" in row)) return row;
  const copy: Record<string, unknown> = { ...row };
  delete copy.kind;
  delete copy.tracking_mode;
  delete copy.key;
  return copy;
}

const trackingMode = (row: unknown): unknown => row && typeof row === "object" && "tracking_mode" in row ? row.tracking_mode : null;

function threadKind(row: unknown): unknown {
  return row && typeof row === "object" && "kind" in row ? row.kind : undefined;
}

/** The legacy lead_threads table (before visibility and kinds) with one thread and its work item. */
const LEGACY_THREADS = [
  `CREATE TABLE lead_threads (
    id TEXT PRIMARY KEY, lead_id TEXT NOT NULL, project_id TEXT NOT NULL, client_thread_id TEXT NOT NULL,
    title TEXT NOT NULL, session_id TEXT, sandbox_name TEXT, work_item_id TEXT NOT NULL, state TEXT NOT NULL,
    model TEXT, initial_prompt TEXT NOT NULL, first_prompt_id TEXT, next_attempt_at TEXT,
    created_at TEXT NOT NULL, last_activity_at TEXT NOT NULL, UNIQUE (lead_id, client_thread_id))`,
  `INSERT INTO lead_threads (id, lead_id, project_id, client_thread_id, title, work_item_id, state, initial_prompt, created_at, last_activity_at)
    VALUES ('legacy-thread', 'legacy-lead', 'legacy', 'legacy-client', 'Legacy chat', 'legacy-work', 'open', 'Initial request', '2026-01-01', '2026-01-01')`,
];
const QUICK_THREAD = `INSERT INTO lead_threads (id, lead_id, project_id, client_thread_id, title, work_item_id, kind, state, initial_prompt, created_at, last_activity_at)
  VALUES ('quick-thread', 'legacy-lead', 'legacy', 'quick-client', 'Quick', NULL, 'quick', 'open', 'Hi', '2026-01-02', '2026-01-02')`;
const WORK_WITHOUT_ITEM = `INSERT INTO lead_threads (id, lead_id, project_id, client_thread_id, title, work_item_id, kind, state, initial_prompt, created_at, last_activity_at)
  VALUES ('broken-thread', 'legacy-lead', 'legacy', 'broken-client', 'Broken', NULL, 'work', 'open', 'Hi', '2026-01-02', '2026-01-02')`;

function threadVisibility(row: unknown): unknown {
  if (!row || typeof row !== "object" || Array.isArray(row) || !("visibility" in row)) return undefined;
  return row.visibility;
}




test("an existing SQLite store adds workspace and chat visibility without changing legacy rows", async () => {
  const dir = mkdtempSync(join(tmpdir(), "orchestra-existing-"));
  try {
    const path = join(dir, "orchestra.db");
    const old = new Database(path, { create: true, strict: true });
    old.run(FIXTURE);
    old.run(`INSERT INTO lead_threads (
      id, lead_id, project_id, client_thread_id, title, session_id, sandbox_name, work_item_id, state, model, initial_prompt,
      first_prompt_id, next_attempt_at, created_at, last_activity_at
    ) VALUES (
      'legacy-thread', 'legacy-lead', 'legacy-project', 'legacy-client', 'Legacy chat', NULL, NULL, 'legacy-work', 'open', NULL,
      'Initial request', NULL, NULL, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z'
    )`);
    old.close();
    const before = snapshot(path);
    expect(before.objects.length).toBeGreaterThan(50);
    expect(before.rows.projects).toHaveLength(1);

    const { db } = await openDb({ path, replica: null });
    const alice = { id: "alice", tenant: "t1", login: "alice@example.com" };
    const store = new OrchestraStore(db);
    const [project] = await store.listProjects(alice);
    // A project made before the tracking mode keeps the states and the board.
    expect(project).toMatchObject({ name: "Shop", kind: "project", role: "owner", version: 1, trackingMode: "workflow" });
    expect((await store.listProjectRepos(alice, project!.id)).map((repo) => [repo.repo, repo.verified, repo.defaultBranch])).toEqual([
      ["octo/shop", true, "main"],
      ["octo/docs", false, null],
    ]);
    expect((await db.tx((tx) => pullRequestsOf(tx, ["s1"]))).map((pr) => [pr.number, pr.draft])).toEqual([[7, true], [8, null]]);
    expect((await db.get<{ cursor: number }>("SELECT cursor FROM dispatch_event_cursor WHERE id = 1"))!.cursor).toBe(9007199254740991);
    const workColumns = await db.all<{ name: string }>("PRAGMA table_info('work_items')");
    expect(workColumns.map(({ name }) => name)).toContain("sponsor_user_id");
    expect(workColumns.map(({ name }) => name)).toContain("agent_assignee");
    await db.close();

    const after = snapshot(path);
    expect(after.objects.filter(({ type, name }) =>
      !(type === "table" && ["projects", "lead_threads", "work_items"].includes(name))
        && !(type === "index" && ["projects_workspace", "projects_key"].includes(name)) && !isRecordedWork({ name })))
      .toEqual(before.objects.filter(({ type, name }) => !(type === "table" && ["projects", "lead_threads", "work_items"].includes(name))));
    expect(after.objects).toHaveLength(before.objects.length + 5 + CANVAS_OBJECTS + 7 + 4 + 2 + 1 + 2);
    // The project key: from the name, and its unique index.
    expect(after.rows.projects?.map((row) => row && typeof row === "object" && "key" in row ? row.key : null)).toEqual(["shop"]);
    expect(after.objects.find(({ type, name }) => type === "index" && name === "projects_key")?.sql).toContain("WHERE key IS NOT NULL");
    expect(after.objects.find(({ type, name }) => type === "table" && name === "projects")?.sql).toContain("tracking_mode TEXT NOT NULL DEFAULT 'workflow'");
    expect(after.rows.projects?.map(trackingMode)).toEqual(["workflow"]);
    expect(after.rows.person_preferences).toEqual([]);
    expect(after.objects.find(({ type, name }) => type === "table" && name === "projects")?.sql).toContain("kind TEXT NOT NULL DEFAULT 'project'");
    expect(after.objects.find(({ type, name }) => type === "index" && name === "projects_workspace")).toBeDefined();
    expect(after.objects.find(({ type, name }) => type === "table" && name === "lead_threads")?.sql).toContain("visibility TEXT NOT NULL DEFAULT 'private'");
    expect(after.rows.projects?.map(withoutProjectKind)).toEqual(before.rows.projects);
    expect(after.rows.projects?.map((row) => row && typeof row === "object" && "kind" in row ? row.kind : null)).toEqual(["project"]);
    expect(after.rows.lead_threads?.map(withoutThreadVisibility)).toEqual(before.rows.lead_threads);
    expect(after.rows.lead_threads?.map(threadVisibility)).toEqual(["private"]);
    expect(after.rows.lead_threads?.map(threadKind)).toEqual(["work"]);
    expect(after.objects.find(({ type, name }) => type === "table" && name === "lead_threads")?.sql).toContain("work_item_id TEXT, state");
    expect(after.objects.find(({ type, name }) => type === "table" && name === "lead_threads")?.sql).toContain("thinking TEXT");
    expect(after.objects.find(({ type, name }) => type === "index" && name === "lead_threads_owner")).toBeDefined();
    expect(after.objects.find(({ type, name }) => type === "table" && name === "work_items")?.sql).toContain("sponsor_user_id TEXT");
    expect(after.objects.find(({ type, name }) => type === "table" && name === "work_items")?.sql).toContain("agent_assignee TEXT");
    expect(after.rows.work_submission_pull_requests).toEqual([]);
    expect(unchangedRows(after.rows, ["projects", "lead_threads"]))
      .toEqual(unchangedRows(before.rows, ["projects", "lead_threads"]));
    expect(after.objects.find(({ type, name }) => type === "table" && name === "work_labels")?.sql).toContain("COLLATE NOCASE");
    expect(after.objects.find(({ type, name }) => type === "table" && name === "work_item_labels")).toBeDefined();
    expect(after.rows.work_labels).toEqual([]);
    expect(after.rows.person_work_comments).toEqual([]);
    expect(after.rows.work_item_labels).toEqual([]);
    const check = new Database(path, { readonly: true });
    expect(all(check, "PRAGMA integrity_check")).toEqual([{ integrity_check: "ok" }]);
    check.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});


test("the selected store upgrades legacy projects and threads, and can migrate again", async () => {
  const db = openTestDb();
  try {
    await db.batch([
      { sql: `CREATE TABLE projects (
        id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, name TEXT NOT NULL, owner_user_id TEXT NOT NULL,
        client_project_id TEXT NOT NULL, state TEXT NOT NULL, version INTEGER NOT NULL,
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL, archived_at TEXT, archive_reason TEXT)` },
      { sql: `INSERT INTO projects (id, tenant_id, name, owner_user_id, client_project_id, state, version, created_at, updated_at)
        VALUES ('legacy', 'test-tenant', 'Legacy', 'owner', 'legacy-client', 'active', 1, '2026-01-01', '2026-01-01')` },
      ...LEGACY_THREADS.map((sql) => ({ sql })),
    ]);
    await migrate(db);
    await migrate(db);
    expect(await db.get<{ kind: string; name: string; tracking_mode: string }>("SELECT kind, name, tracking_mode FROM projects WHERE id = 'legacy'"))
      .toEqual({ kind: "project", name: "Legacy", tracking_mode: "workflow" });
    expect(await db.all<{ name: string }>("SELECT name FROM pragma_table_info('projects')")).toContainEqual({ name: "kind" });
    expect(await db.get<{ visibility: string }>("SELECT visibility FROM lead_threads WHERE id = 'legacy-thread'")).toEqual({ visibility: "private" });
    expect(await db.all<{ name: string }>("SELECT name FROM pragma_table_info('lead_threads')")).toContainEqual({ name: "visibility" });
    // Thread kinds: the old thread is a work thread with its item; a quick thread has none; a work thread needs one.
    expect(await db.get("SELECT kind, work_item_id FROM lead_threads WHERE id = 'legacy-thread'")).toEqual({ kind: "work", work_item_id: "legacy-work" });
    expect(await db.get("SELECT \"notnull\" AS required FROM pragma_table_info('lead_threads') WHERE name = 'work_item_id'")).toEqual({ required: 0 });
    expect(await db.all<{ name: string }>("SELECT name FROM pragma_table_info('lead_threads')")).toContainEqual({ name: "thinking" });
    expect(await db.get("SELECT thinking FROM lead_threads WHERE id = 'legacy-thread'")).toEqual({ thinking: null });
    await db.run(QUICK_THREAD);
    expect(await db.get("SELECT kind, work_item_id FROM lead_threads WHERE id = 'quick-thread'")).toEqual({ kind: "quick", work_item_id: null });
    await expect(db.run(WORK_WITHOUT_ITEM)).rejects.toThrow();
    await migrate(db);
    expect(await db.all("SELECT id, kind FROM lead_threads ORDER BY id")).toEqual([{ id: "legacy-thread", kind: "work" }, { id: "quick-thread", kind: "quick" }]);
    expect(await db.all("SELECT name FROM sqlite_master WHERE name LIKE 'lead_threads%' ORDER BY name"))
      .toEqual([{ name: "lead_threads" }, { name: "lead_threads_owner" }]);
  } finally {
    await db.close();
  }
});

/**
 * Projects before keys: three shared projects of one tenant with the same key from their names (two with the same name),
 * one of another tenant, and a workspace. Inserted out of created order: the order of the keys is the created time.
 */
const KEYLESS_PROJECTS = [
  `CREATE TABLE projects (
    id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, name TEXT NOT NULL, owner_user_id TEXT NOT NULL,
    client_project_id TEXT NOT NULL, state TEXT NOT NULL, version INTEGER NOT NULL,
    created_at TEXT NOT NULL, updated_at TEXT NOT NULL, archived_at TEXT, archive_reason TEXT)`,
  ...[
    ["third", "t1", "Shop!", "2026-03-01"],
    ["first", "t1", "Shop", "2026-01-01"],
    ["second", "t1", "shop", "2026-02-01"],
    ["other-tenant", "t2", "Shop", "2026-04-01"],
    ["digits", "t1", "42", "2026-05-01"],
  ].map(([id, tenant, name, at]) => `INSERT INTO projects (id, tenant_id, name, owner_user_id, client_project_id, state, version, created_at, updated_at)
    VALUES ('${id}', '${tenant}', '${name}', 'owner', '${id}', 'active', 1, '${at}', '${at}')`),
];
const WORKSPACE_ROW = `INSERT INTO projects (id, tenant_id, name, owner_user_id, client_project_id, kind, state, version, created_at, updated_at)
  VALUES ('ws', 't1', 'Workspace', 'owner', '', 'workspace', 'active', 1, '2026-01-01', '2026-01-01')`;
const BACKFILLED = [
  { id: "digits", key: "p-42", name: "42" },
  { id: "first", key: "shop", name: "Shop" },
  { id: "other-tenant", key: "shop", name: "Shop" },
  { id: "second", key: "shop-2", name: "shop" },
  { id: "third", key: "shop-3", name: "Shop!" },
  { id: "ws", key: null, name: "Workspace" },
];

test("the selected store backfills project keys from the names: duplicates get -2, -3 in created order; names stay", async () => {
  const db = openTestDb();
  try {
    await db.batch(KEYLESS_PROJECTS.map((sql) => ({ sql })));
    // The kind column first, so that a workspace exists before the keys (it gets none).
    await db.run("ALTER TABLE projects ADD COLUMN kind TEXT NOT NULL DEFAULT 'project' CHECK (kind IN ('project', 'workspace'))");
    await db.run(WORKSPACE_ROW);
    await migrate(db);
    await migrate(db);
    expect(await db.all("SELECT id, key, name FROM projects ORDER BY id")).toEqual(BACKFILLED);
    // The index: a key is unique in its tenant.
    await expect(db.run("UPDATE projects SET key = 'shop' WHERE id = 'second'")).rejects.toThrow();
    // A row that an older image makes after the migration has no key: the next start gives it one.
    await db.run(`INSERT INTO projects (id, tenant_id, name, owner_user_id, client_project_id, state, version, created_at, updated_at)
      VALUES ('late', 't1', 'Shop', 'owner', 'late', 'active', 1, '2026-06-01', '2026-06-01')`);
    await migrate(db);
    expect(await db.get("SELECT key FROM projects WHERE id = 'late'")).toEqual({ key: "shop-4" });
  } finally {
    await db.close();
  }
});

test("the writer's migration (plain SQLite) backfills the same project keys", () => {
  const db = new Database(":memory:", { strict: true });
  try {
    for (const sql of KEYLESS_PROJECTS) db.run(sql);
    db.run("ALTER TABLE projects ADD COLUMN kind TEXT NOT NULL DEFAULT 'project' CHECK (kind IN ('project', 'workspace'))");
    db.run(WORKSPACE_ROW);
    migrateSqlite(db);
    migrateSqlite(db);
    expect(all(db, "SELECT id, key, name FROM projects ORDER BY id")).toEqual(BACKFILLED);
    expect(() => db.run("UPDATE projects SET key = 'shop' WHERE id = 'second'")).toThrow();
  } finally {
    db.close();
  }
});

test("the writer's migration (plain SQLite) makes thread kinds once and keeps the legacy thread", () => {
  const db = new Database(":memory:", { strict: true });
  try {
    for (const sql of LEGACY_THREADS) db.run(sql);
    migrateSqlite(db);
    migrateSqlite(db);
    expect(all(db, "SELECT id, kind, work_item_id, visibility, thinking FROM lead_threads")).toEqual([
      { id: "legacy-thread", kind: "work", work_item_id: "legacy-work", visibility: "private", thinking: null },
    ]);
    db.run(QUICK_THREAD);
    expect(() => db.run(WORK_WITHOUT_ITEM)).toThrow();
    migrateSqlite(db);
    expect(all(db, "SELECT id, kind FROM lead_threads ORDER BY id")).toEqual([{ id: "legacy-thread", kind: "work" }, { id: "quick-thread", kind: "quick" }]);
    expect(all(db, "PRAGMA integrity_check")).toEqual([{ integrity_check: "ok" }]);
  } finally {
    db.close();
  }
});

test("a new store keeps earlier schema objects apart from the workspace, chat visibility and recorded work migrations", async () => {
  const isApplicationObject = ({ name }: { name: string }) => !name.startsWith("sqlite_") && !name.startsWith("_litestream_");
  const old = new Database(":memory:");
  old.run(FIXTURE);
  const before = (all(old, "SELECT type, name, sql FROM sqlite_master ORDER BY type, name") as Snapshot["objects"]).filter(isApplicationObject);
  old.close();
  const db = openTestDb();
  await migrate(db);
  const now = (await db.all<{ type: string; name: string; sql: string | null }>("SELECT type, name, sql FROM sqlite_master ORDER BY type, name")).filter(isApplicationObject);
  const workColumns = await db.all<{ name: string }>("PRAGMA table_info('work_items')");
  expect(workColumns.map(({ name }) => name)).toContain("sponsor_user_id");
  expect(workColumns.map(({ name }) => name)).toContain("agent_assignee");
  await db.close();
  expect(now).toEqual(expect.arrayContaining(before.filter(({ type, name }) => !(type === "table" && ["projects", "lead_threads", "work_items"].includes(name)))));
  // The new objects: the index projects_workspace and the table work_submission_pull_requests.
  // And the table person_preferences, and the canvas tables (canvases with its two indexes, canvas_versions,
  // canvas_choices, canvas_project_defaults, canvas_trust, canvas_state), and the lead edit of a canvas
  // (lead_thread_contexts and canvas_proposals, each with an index), and project_lead_defaults, and projects_key,
  // and project_agents.
  expect(now).toHaveLength(before.length + 3 + 8 + 4 + 4 + 2 + 1 + 1 + 1);
  expect(now.find(({ type, name }) => type === "table" && name === "projects")?.sql).toContain("tracking_mode TEXT NOT NULL DEFAULT 'workflow'");
  expect(now.find(({ type, name }) => type === "table" && name === "person_preferences")).toBeDefined();
  expect(now.find(({ type, name }) => type === "table" && name === "projects")?.sql).toContain("kind TEXT NOT NULL DEFAULT 'project'");
  expect(now.find(({ type, name }) => type === "table" && name === "lead_threads")?.sql).toContain("visibility TEXT NOT NULL DEFAULT 'private'");
  expect(now.find(({ type, name }) => type === "index" && name === "projects_workspace")).toBeDefined();
  expect(now.find(({ type, name }) => type === "table" && name === "work_submission_pull_requests")).toBeDefined();
  expect(now.find(({ type, name }) => type === "table" && name === "work_labels")?.sql).toContain("COLLATE NOCASE");
  expect(now.find(({ type, name }) => type === "table" && name === "work_item_labels")).toBeDefined();
  expect(now.find(({ type, name }) => type === "table" && name === "work_items")?.sql).toContain("sponsor_user_id TEXT");
  expect(now.find(({ type, name }) => type === "table" && name === "work_items")?.sql).toContain("agent_assignee TEXT");
  expect(now.find(({ type, name }) => type === "table" && name === "project_lead_defaults")).toBeDefined();
});



test("the first handover migrates workspace kind and adds handoff_position", async () => {
  const dir = mkdtempSync(join(tmpdir(), "orchestra-existing-handoff-"));
  try {
    const source = join(dir, "before.db");
    const old = new Database(source, { create: true, strict: true });
    old.run(FIXTURE);
    old.close();
    const before = snapshot(source);
    let remote: Uint8Array = readFileSync(source);
    let holder: string | null = null;
    const lock: Lock = {
      acquire: async () => (holder === null ? ((holder = "a"), true) : holder === "a"),
      renew: async () => {},
      release: async () => {
        holder = null;
      },
      nextEpoch: async () => 7,
      request: async () => {},
      requests: async () => "",
    };
    const replica: Replica<Database> = {
      exists: async () => true,
      openReader: async () => new Database(":memory:"),
      restore: async (path) => writeFileSync(path, remote),
      replicate: (path) => {
        const { promise: exited, resolve: done } = Promise.withResolvers<void>();
        return {
          exited,
          stop: async () => {
            done();
            const db = new Database(path, { readonly: true });
            remote = db.serialize();
            db.close();
          },
          kill: () => done(),
        };
      },
    };
    const { db, handoff } = await openReplicatedDb(join(dir, "orchestra.db"), { lock, replica, retryMs: 5, renewMs: 60_000, checkMs: 1_000_000, holdMs: 60_000, log: () => {} });
    await handoff.write();
    await db.close();

    const after = join(dir, "after.db");
    writeFileSync(after, remote);
    const now = snapshot(after);
    const check = new Database(after, { readonly: true });
    const workColumns = all(check, "PRAGMA table_info('work_items')") as { name: string }[];
    check.close();
    expect(workColumns.map(({ name }) => name)).toContain("sponsor_user_id");
    expect(workColumns.map(({ name }) => name)).toContain("agent_assignee");
    expect(now.objects.find(({ type, name }) => type === "table" && name === "work_items")?.sql).toContain("sponsor_user_id TEXT");
    expect(now.objects.find(({ type, name }) => type === "table" && name === "work_items")?.sql).toContain("agent_assignee TEXT");
    expect(now.objects.filter(({ type, name }) =>
      !(type === "table" && ["projects", "lead_threads", "work_items", "handoff_position"].includes(name))
        && !(type === "index" && ["projects_workspace", "projects_key"].includes(name)) && !isRecordedWork({ name })))
      .toEqual(before.objects.filter(({ type, name }) => !(type === "table" && ["projects", "lead_threads", "work_items"].includes(name))));
    expect(now.objects).toHaveLength(before.objects.length + 6 + CANVAS_OBJECTS + 7 + 4 + 2 + 1 + 2);
    expect(now.rows.projects?.map((row) => row && typeof row === "object" && "key" in row ? row.key : null)).toEqual(["shop"]);
    expect(now.rows.projects?.map(trackingMode)).toEqual(["workflow"]);
    expect(now.rows.projects?.map(withoutProjectKind)).toEqual(before.rows.projects);
    expect(now.rows.projects?.map((row) => row && typeof row === "object" && "kind" in row ? row.kind : null)).toEqual(["project"]);
    expect(now.rows.lead_threads?.map(withoutThreadVisibility)).toEqual(before.rows.lead_threads);
    expect(now.rows.lead_threads?.every((row) => threadKind(row) === "work")).toBe(true);
    expect(now.rows.handoff_position).toEqual([{ id: 1, epoch: 7 }]);
    expect(now.rows.work_submission_pull_requests).toEqual([]);
    expect(now.rows.work_labels).toEqual([]);
    expect(now.rows.work_item_labels).toEqual([]);
    expect(unchangedRows(now.rows, ["projects", "lead_threads", "handoff_position"]))
      .toEqual(unchangedRows(before.rows, ["projects", "lead_threads"]));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
