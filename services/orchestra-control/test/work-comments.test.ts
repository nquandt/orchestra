import { describe, expect, test } from "bun:test";
import { ProjectMemoryEntry, WorkCommentList } from "@orchestra/orchestra-contract";
import { AgentMemoryStore } from "../src/agent-memory.ts";
import { DevAuth } from "../src/auth.ts";
import { openTestDb } from "./test-db.ts";
import { createApp } from "../src/app.ts";
import { migrate } from "../src/schema.ts";
import { OrchestraError, OrchestraStore, type Caller } from "../src/store.ts";
import { WorkStore } from "../src/work.ts";
import { addWorkComment } from "../src/work-comments.ts";

const SESSION = "session-agent-001";
const OTHER_SESSION = "session-agent-002";
const alice: Caller = { id: "alice", tenant: "dev", login: "alice@dev.local" };

async function environment() {
  const db = openTestDb();
  await migrate(db);
  const store = new OrchestraStore(db);
  const work = new WorkStore(db);
  const handle = createApp({ store, work, auth: new DevAuth(), webConfig: { mode: "dev" } });
  const call = async (method: string, path: string, who: string, body?: unknown) => {
    const response = await handle(new Request(`http://localhost${path}`, {
      method,
      headers: { authorization: `Bearer dev:${who}`, ...(body === undefined ? {} : { "content-type": "application/json" }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    }));
    return { status: response.status, body: await response.json().catch(() => null) as unknown };
  };
  await call("GET", "/v1/me", "alice");
  const { project } = await store.createProject(alice, { name: "Work comments", clientProjectId: "work-comments" });
  const created = await work.createForSession(alice, project.id, {
    title: "Agent task", description: "", priority: 0, clientItemId: "agent-task-0001", dependencies: [],
  }, SESSION, "proposed");
  const item = "item" in created ? created.item : created;
  return { db, store, work, call, projectId: project.id, itemId: item.id };
}

async function refusal(operation: Promise<unknown>): Promise<string | null> {
  try { await operation; return null; } catch (error) { if (error instanceof OrchestraError) return error.code; throw error; }
}

describe("work comments and project memory", () => {
  test("adds idempotent comments from a linked session and lists them", async () => {
    const e = await environment();
    try {
      const args = { itemId: e.itemId, text: "The regression test covers the retry path." };
      const first = await addWorkComment(e.db, alice, e.projectId, SESSION, "comment-0001", args);
      const replay = await addWorkComment(e.db, alice, e.projectId, SESSION, "comment-0001", args);
      expect(replay).toEqual(first);
      expect(await refusal(addWorkComment(e.db, alice, e.projectId, SESSION, "comment-0001", { ...args, text: "Different text." }))).toBe("conflict");
      expect(await refusal(addWorkComment(e.db, alice, e.projectId, OTHER_SESSION, "comment-0002", args))).toBe("forbidden");
      expect(await refusal(addWorkComment(e.db, alice, e.projectId, SESSION, "comment-0003", { itemId: e.itemId, text: ["api_key", "=", "X".repeat(16)].join("") }))).toBe("secret_detected");

      const listed = await e.call("GET", `/v1/projects/${e.projectId}/work/${e.itemId}/comments`, "alice");
      expect(WorkCommentList.parse(listed.body).items).toEqual([first]);
      expect((await e.call("GET", `/v1/projects/${e.projectId}/work/${e.itemId}/comments`, "outsider")).status).toBe(404);
      const audit = await e.store.auditOf(e.projectId);
      expect(audit.filter((row) => row.action === "work_comment.added")).toHaveLength(1);
      expect(JSON.stringify(audit)).not.toContain("retry path");
    } finally {
      await e.db.close();
    }
  });

  test("accepts person comments with idempotency, write access and old-client response compatibility", async () => {
    const e = await environment();
    try {
      await e.call("GET", "/v1/me", "bob");
      await e.store.setMember(alice, e.projectId, "bob", "viewer");
      const path = `/v1/projects/${e.projectId}/work/${e.itemId}/comments`;
      const input = { clientCommentId: "person-comment-0001", text: "The API retry is covered." };
      const first = await e.call("POST", path, "alice", input);
      expect(first.status).toBe(201);
      expect(first.body).toMatchObject({ author: "alice", sessionId: "", authorKind: "person", text: input.text });
      expect(await e.call("POST", path, "alice", input)).toMatchObject(first);
      expect((await e.call("POST", path, "alice", { ...input, text: "Different content." })).status).toBe(409);
      expect((await e.call("POST", path, "bob", { clientCommentId: "viewer-comment-0001", text: "Read only." })).status).toBe(403);
      expect((await e.call("POST", path, "outsider", { clientCommentId: "outsider-comment-0001", text: "No access." })).status).toBe(404);
      expect((await e.call("POST", path, "alice", { clientCommentId: "empty-comment-0001", text: " " })).status).toBe(400);
      expect((await e.call("POST", path, "alice", { clientCommentId: "long-comment-0001", text: "x".repeat(4001) })).status).toBe(400);
      expect((await e.call("POST", path, "alice", { clientCommentId: "secret-comment-0001", text: ["api_key", "=", "X".repeat(16)].join("") })).status).toBe(400);
      expect((await e.call("POST", path, "alice", { text: "An older client has no clientCommentId." })).status).toBe(400);

      const listed = await e.call("GET", path, "alice");
      expect(WorkCommentList.parse(listed.body)).toMatchObject({ canComment: true, items: [first.body] });
      expect(WorkCommentList.parse({ items: [{
        id: "legacy-comment", projectId: e.projectId, itemId: e.itemId, author: "alice", sessionId: SESSION,
        text: "Old response shape.", createdAt: "2026-12-01T10:00:00.000Z",
      }] }).items[0]).not.toHaveProperty("authorKind");
      expect(WorkCommentList.parse(await e.call("GET", path, "bob").then((response) => response.body)).canComment).toBe(false);
    } finally {
      await e.db.close();
    }
  });
  test("adds idempotent project memory and refuses viewers, archived projects and secrets", async () => {
    const e = await environment();
    try {
      const memory = new AgentMemoryStore(e.db);
      const entry = ProjectMemoryEntry.parse(await memory.add(alice, e.projectId, SESSION, "memory-0001", "The worker uses a single-writer SQLite store."));
      expect(await memory.add(alice, e.projectId, SESSION, "memory-0001", "The worker uses a single-writer SQLite store.")).toEqual(entry);
      expect((await e.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM project_memory_entries WHERE project_id = ?", e.projectId))?.n).toBe(1);

      await e.call("GET", "/v1/me", "viewer");
      await e.store.setMember(alice, e.projectId, "viewer", "viewer");
      const viewer: Caller = { id: "viewer", tenant: "dev", login: "viewer@dev.local" };
      expect(await refusal(memory.add(viewer, e.projectId, SESSION, "memory-0002", "A note."))).toBe("forbidden");
      expect(await refusal(memory.add(alice, e.projectId, SESSION, "memory-0003", ["api_key", "=", "X".repeat(16)].join("")))).toBe("secret_detected");
      await e.call("POST", `/v1/projects/${e.projectId}/archive`, "alice", { reason: "owner_request" });
      expect(await refusal(memory.add(alice, e.projectId, SESSION, "memory-0004", "No archived writes."))).toBe("invalid_state");
    } finally {
      await e.db.close();
    }
  });
});
