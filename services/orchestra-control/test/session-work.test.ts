import { describe, expect, test } from "bun:test";
import { sessionWorkItemTitle, WorkItem as WorkItemSchema } from "@orchestra/orchestra-contract";
import { DevAuth } from "../src/auth.ts";
import { SqliteDb } from "../src/db.ts";
import { migrate } from "../src/schema.ts";
import { SessionWorkStore } from "../src/session-work.ts";
import { OrchestraError, OrchestraStore, type Caller } from "../src/store.ts";
import { WorkStore } from "../src/work.ts";
import { createApp } from "../src/app.ts";

const alice: Caller = { id: "alice", tenant: "dev", login: "alice@dev.local" };
const bob: Caller = { id: "bob", tenant: "dev", login: "bob@dev.local" };

async function setup() {
  const db = SqliteDb.open(":memory:");
  await migrate(db);
  const store = new OrchestraStore(db);
  const work = new WorkStore(db);
  const sessions = new SessionWorkStore(db, work);
  await store.touchUser(alice);
  await store.touchUser(bob);
  const { project } = await store.createProject(alice, { name: "Session tracking", clientProjectId: "session-tracking" });
  await store.setMember(alice, project.id, bob.id, "viewer");
  return { db, store, work, sessions, project };
}

async function errorCode(result: Promise<unknown>): Promise<string | null> {
  try { await result; return null; } catch (error) { return error instanceof OrchestraError ? error.code : null; }
}

describe("project session work links", () => {
  test("derives a short first-line title and uses the sandbox name without a prompt", () => {
    expect(sessionWorkItemTitle("  Fix session links  \nMore details", "worker")).toBe("Fix session links");
    expect(sessionWorkItemTitle("x".repeat(100), "worker")).toBe(`${"x".repeat(77)}...`);
    expect(sessionWorkItemTitle("", "worker")).toBe("Session in worker");
  });

  test("creates in-work session items without claims, assigns link roles, and reviews only by explicit move", async () => {
    const env = await setup();
    try {
      const first = await env.sessions.link(alice, env.project.id, {
        sessionId: "sand-session-1", sandboxName: "worker", clientItemId: "cli-1", prompt: "Fix the first issue\nDetails",
      });
      expect(first.title).toBe("Fix the first issue");
      expect(first.description).toBe("Fix the first issue\nDetails");
      expect(first.state).toBe("in_work");
      expect(first.claim).toBeNull();

      const repeated = await env.sessions.link(alice, env.project.id, {
        sessionId: "sand-session-1", sandboxName: "worker", workItemId: first.id, clientItemId: "cli-1",
      });
      expect(repeated.id).toBe(first.id);
      const followUp = await env.sessions.link(alice, env.project.id, {
        sessionId: "sand-session-2", sandboxName: "worker-2", workItemId: first.id, clientItemId: "cli-2",
      });
      expect(followUp.id).toBe(first.id);
      expect(await env.sessions.linksForProject(alice, env.project.id)).toEqual([
        expect.objectContaining({ sessionId: "sand-session-1", role: "primary" }),
        expect.objectContaining({ sessionId: "sand-session-2", role: "follow-up" }),
      ]);
      expect((await env.work.get(alice, env.project.id, first.id)).state).toBe("in_work");
      const reviewed = await env.work.reviewLinkedSession(alice, first.id, first.version);
      expect(reviewed.state).toBe("in_review");
      expect(await errorCode(env.work.reviewLinkedSession(alice, first.id, first.version))).toBe("version_conflict");
      const proposed = await env.work.create(alice, env.project.id, { title: "chosen ready item", description: "", priority: 0, clientItemId: "chosen-ready", dependencies: [] });
      const ready = await env.work.promote(alice, proposed.id, proposed.version, "person_promoted");
      const linkedReady = await env.sessions.link(alice, env.project.id, {
        sessionId: "sand-session-ready", sandboxName: "worker-ready", workItemId: ready.id, clientItemId: "chosen-ready",
      });
      expect(linkedReady.state).toBe("ready");
      expect(linkedReady.version).toBe(ready.version);
    } finally {
      await env.db.close();
    }
  });

  test("work-item creation retries do not overwrite existing human text", async () => {
    const env = await setup();
    try {
      const first = await env.work.createSessionItem(alice, env.project.id, { clientItemId: "stable", prompt: "Initial title\nDescription", sandboxName: "worker" });
      const again = await env.work.createSessionItem(alice, env.project.id, { clientItemId: "stable", prompt: "Changed title", sandboxName: "worker" });
      expect(again.id).toBe(first.id);
      expect(again.title).toBe("Initial title");
      expect(again.state).toBe("in_work");
    } finally {
      await env.db.close();
    }
  });

  test("HTTP routes restrict links and expose an explicit review move to project writers", async () => {
    const env = await setup();
    const handle = createApp({ store: env.store, work: env.work, auth: new DevAuth(), webConfig: { mode: "dev" } });
    const call = async (method: string, path: string, who: string, body?: unknown) => {
      const response = await handle(new Request(`http://localhost${path}`, {
        method,
        headers: { authorization: `Bearer dev:${who}`, ...(body === undefined ? {} : { "content-type": "application/json" }) },
        body: body === undefined ? undefined : JSON.stringify(body),
      }));
      return { status: response.status, body: await response.json() as Record<string, unknown> };
    };
    try {
      const path = `/v1/projects/${env.project.id}`;
      expect((await call("POST", `${path}/sessions/work-item`, "bob", { clientItemId: "viewer", prompt: "No", sandboxName: "worker" })).status).toBe(403);
      const made = await call("POST", `${path}/sessions/work-item`, "alice", { clientItemId: "route-item", prompt: "Review this\nSecond line", sandboxName: "worker" });
      expect(made.status).toBe(201);
      const item = WorkItemSchema.parse(made.body);
      expect(item).toMatchObject({ title: "Review this", description: "Review this\nSecond line", state: "in_work", claimHolder: null });

      const linkBody = { sessionId: "sand-route-session", sandboxName: "worker", workItemId: item.id, clientItemId: "route-item" };
      expect((await call("POST", `${path}/sessions/link`, "bob", linkBody)).status).toBe(403);
      const linked = await call("POST", `${path}/sessions/link`, "alice", linkBody);
      expect(linked.status).toBe(200);
      expect(WorkItemSchema.parse(linked.body).id).toBe(item.id);
      const repeated = await call("POST", `${path}/sessions/link`, "alice", linkBody);
      expect(repeated.status).toBe(200);

      expect((await call("GET", `${path}/sessions/links`, "bob")).status).toBe(200);
      expect((await call("POST", `${path}/work/${item.id}/review`, "bob", { expectedVersion: item.version })).status).toBe(403);
      const review = await call("POST", `${path}/work/${item.id}/review`, "alice", { expectedVersion: item.version });
      expect(review.status).toBe(200);
      expect(WorkItemSchema.parse(review.body).state).toBe("in_review");
      expect((await call("POST", `${path}/work/${item.id}/review`, "alice", { expectedVersion: item.version })).status).toBe(409);
    } finally {
      await env.db.close();
    }
  });
});
