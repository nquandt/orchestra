import { describe, expect, test } from "bun:test";
import { DevAuth } from "../src/auth.ts";
import { openTestDb } from "./test-db.ts";
import { migrate } from "../src/schema.ts";
import { OrchestraError, OrchestraStore, type Caller } from "../src/store.ts";
import { createApp } from "../src/app.ts";
import { WorkStore } from "../src/work.ts";
import { listWorkComments } from "../src/work-comments.ts";
import { Project as ProjectSchema, WorkItem as WorkItemSchema, WorkItemDetail as WorkItemDetailSchema } from "@orchestra/orchestra-contract";
import type { WorkItem } from "@orchestra/orchestra-contract";

const START = Date.parse("2026-12-15T10:00:00.000Z");
const PR = "https://github.com/acme/api/pull/7";

async function environment() {
  let clock = START;
  const db = openTestDb();
  await migrate(db);
  const store = new OrchestraStore(db, { now: () => new Date(clock) });
  const work = new WorkStore(db, { now: () => new Date(clock) });
  const owner: Caller = { id: "alice", tenant: "test", login: "alice@test.local" };
  const { project } = await store.createProject(owner, { name: "Record", clientProjectId: "record-project" });
  let next = 0;
  const create = (input: Partial<{ dependencies: string[]; state: "proposed" | "ready" }> = {}) =>
    work.create(owner, project.id, {
      title: `item-${next}`, description: "", priority: 0, clientItemId: `client-${next++}`,
      dependencies: input.dependencies ?? [], ...(input.state ? { state: input.state } : {}),
    });
  return {
    db, work, owner, projectId: project.id, create,
    advance(milliseconds: number) { clock += milliseconds; },
    async close() { await db.close(); },
  };
}

async function errorCode(result: Promise<unknown>): Promise<string | null> {
  try {
    await result;
    return null;
  } catch (error) {
    if (error instanceof OrchestraError) return error.code;
    throw error;
  }
}

describe("recording work done outside Orchestra", () => {
  test("a ready item moves to done with an external submission, a transition and an audit row", async () => {
    const e = await environment();
    try {
      const item = await e.create({ state: "ready" });
      const done = await e.work.record(e.owner, item.id, {
        expectedVersion: item.version, pullRequests: [PR, "https://github.com/acme/web/pull/12", PR],
      });
      expect(done).toMatchObject({ state: "done", cause: "recorded", version: item.version + 1, claimHolder: null });
      const detail = await e.work.get(e.owner, e.projectId, item.id);
      expect(detail.submission).toEqual({
        kind: "external", ref: "alice", submittedAt: new Date(START).toISOString(), branch: null,
        pullRequests: [
          { url: PR, repository: "acme/api", number: 7, head: null, base: null, draft: null },
          { url: "https://github.com/acme/web/pull/12", repository: "acme/web", number: 12, head: null, base: null, draft: null },
        ],
      });
      expect(detail.transitions.at(-1)).toMatchObject({ from: "ready", to: "done", cause: "recorded", actor: "alice" });
      // The list of the project (the board) has the same submission.
      const listed = (await e.work.list(e.owner, e.projectId)).find((entry) => entry.id === item.id);
      expect(listed?.submission).toEqual(detail.submission);
      const audit = await e.db.all<{ action: string; details: string }>(
        "SELECT action, details FROM audit WHERE target = ? ORDER BY at, action", item.id,
      );
      expect(audit.map((row) => row.action)).toEqual(expect.arrayContaining(["work_item.moved", "work_item.recorded"]));
      expect(JSON.parse(audit.find((row) => row.action === "work_item.recorded")!.details)).toEqual({ pullRequests: "2" });
      // No comment without a note.
      expect(await listWorkComments(e.db, e.owner, e.projectId, item.id)).toEqual([]);
    } finally {
      await e.close();
    }
  });

  test("a proposed item and an item in review can be recorded", async () => {
    const e = await environment();
    try {
      const proposed = await e.create();
      expect(proposed.state).toBe("proposed");
      expect(await e.work.record(e.owner, proposed.id, { expectedVersion: proposed.version, pullRequests: [PR] }))
        .toMatchObject({ state: "done", cause: "recorded" });

      let review: WorkItem = await e.create({ state: "ready" });
      const claim = await e.work.claim(e.owner, review.id, { sessionId: "runner", expectedVersion: review.version });
      review = await e.work.submit(e.owner, review.id, { sessionId: "runner", claimNumber: claim.claimNumber });
      expect(review.state).toBe("in_review");
      expect(await e.work.record(e.owner, review.id, { expectedVersion: review.version, pullRequests: [PR] }))
        .toMatchObject({ state: "done", cause: "recorded" });
      const detail = await e.work.get(e.owner, e.projectId, review.id);
      expect(detail.transitions.at(-1)).toMatchObject({ from: "in_review", to: "done", cause: "recorded" });
      expect(detail.submission?.kind).toBe("external");
    } finally {
      await e.close();
    }
  });

  test("a final item, a live claim and an open dispatch are refused; an in_work item with no live claim is recorded", async () => {
    const e = await environment();
    try {
      const done = await e.create({ state: "ready" });
      const recorded = await e.work.record(e.owner, done.id, { expectedVersion: done.version, pullRequests: [PR] });
      expect(await errorCode(e.work.record(e.owner, done.id, { expectedVersion: recorded.version, pullRequests: [PR] }))).toBe("invalid_transition");

      const cancelled = await e.create();
      const gone = await e.work.cancel(e.owner, cancelled.id, cancelled.version, "person_cancelled");
      expect(await errorCode(e.work.record(e.owner, cancelled.id, { expectedVersion: gone.version, pullRequests: [PR] }))).toBe("invalid_transition");

      const claimed = await e.create({ state: "ready" });
      const claim = await e.work.claim(e.owner, claimed.id, { sessionId: "runner", expectedVersion: claimed.version });
      expect(await errorCode(e.work.record(e.owner, claimed.id, { expectedVersion: claim.item.version, pullRequests: [PR] }))).toBe("invalid_transition");
      expect((await e.work.get(e.owner, e.projectId, claimed.id)).state).toBe("in_work");
      // Once the claim has expired (and before the sweep returns the item), the work can be recorded.
      e.advance(30 * 60_000);
      expect(await e.work.record(e.owner, claimed.id, { expectedVersion: claim.item.version, pullRequests: [PR] }))
        .toMatchObject({ state: "done", claimHolder: null, claimUntil: null });

      // An in_work item with no claim (a person session item).
      const sessionItem = await e.work.createSessionItem(e.owner, e.projectId, { clientItemId: "session-item", prompt: "fix it", sandboxName: "box" });
      expect(sessionItem).toMatchObject({ state: "in_work", claimHolder: null });
      expect((await e.work.record(e.owner, sessionItem.id, { expectedVersion: sessionItem.version, pullRequests: [PR] })).state).toBe("done");

      const dispatched = await e.create({ state: "ready" });
      const at = new Date(START).toISOString();
      await e.db.run(
        `INSERT INTO dispatches (id, project_id, item_id, state, result, tries, next_at, session_id, prompt_id, claim_number,
         requested_by, start_limit_ms, created_at, updated_at, version) VALUES (?, ?, ?, 'held', 'claim_lost', 1, NULL, NULL, NULL, NULL, 'alice', 60000, ?, ?, 1)`,
        "dsp_open", e.projectId, dispatched.id, at, at,
      );
      expect(await errorCode(e.work.record(e.owner, dispatched.id, { expectedVersion: dispatched.version, pullRequests: [PR] }))).toBe("invalid_transition");
      expect((await e.work.get(e.owner, e.projectId, dispatched.id)).state).toBe("ready");
    } finally {
      await e.close();
    }
  });

  test("a stale version is a conflict and changes nothing", async () => {
    const e = await environment();
    try {
      const item = await e.create({ state: "ready" });
      expect(await errorCode(e.work.record(e.owner, item.id, { expectedVersion: item.version + 1, pullRequests: [PR], note: "late" }))).toBe("version_conflict");
      const detail = await e.work.get(e.owner, e.projectId, item.id);
      expect(detail).toMatchObject({ state: "ready", version: item.version, submission: null });
      expect(await listWorkComments(e.db, e.owner, e.projectId, item.id)).toEqual([]);
    } finally {
      await e.close();
    }
  });

  test("a dependent item unblocks as after a complete", async () => {
    const e = await environment();
    try {
      const dependency = await e.create({ state: "ready" });
      const dependent = await e.create({ state: "ready", dependencies: [dependency.id] });
      expect((await e.work.next(e.owner, e.projectId, 10)).map((item) => item.id)).toEqual([dependency.id]);
      expect(await errorCode(e.work.claim(e.owner, dependent.id, { sessionId: "runner", expectedVersion: dependent.version }))).toBe("dependency_open");
      await e.work.record(e.owner, dependency.id, { expectedVersion: dependency.version, pullRequests: [PR] });
      expect((await e.work.next(e.owner, e.projectId, 10)).map((item) => item.id)).toEqual([dependent.id]);
      expect((await e.work.claim(e.owner, dependent.id, { sessionId: "runner", expectedVersion: dependent.version })).item.state).toBe("in_work");
    } finally {
      await e.close();
    }
  });

  test("the note becomes a comment of the caller on the item", async () => {
    const e = await environment();
    try {
      const item = await e.create({ state: "ready" });
      await e.work.record(e.owner, item.id, { expectedVersion: item.version, pullRequests: [PR], note: "  Fixed in the API repo.  " });
      const comments = await listWorkComments(e.db, e.owner, e.projectId, item.id);
      expect(comments).toEqual([expect.objectContaining({
        projectId: e.projectId, itemId: item.id, author: "alice", sessionId: "", text: "Fixed in the API repo.", createdAt: new Date(START).toISOString(),
      })]);
    } finally {
      await e.close();
    }
  });
});

describe("the record route", () => {
  test("members record, viewers get 403, outsiders 404; a bad address is 400 and a stale version 409", async () => {
    const db = openTestDb();
    await migrate(db);
    const store = new OrchestraStore(db, { now: () => new Date(START) });
    const work = new WorkStore(db, { now: () => new Date(START) });
    const handle = createApp({ store, work, auth: new DevAuth(), webConfig: { mode: "dev" } });
    const call = async (method: string, path: string, who: string, body?: unknown) => {
      const response = await handle(new Request(`http://localhost${path}`, {
        method,
        headers: { authorization: `Bearer dev:${who}`, ...(body === undefined ? {} : { "content-type": "application/json" }) },
        body: body === undefined ? undefined : JSON.stringify(body),
      }));
      return { status: response.status, body: await response.json() as unknown };
    };
    try {
      const projectId = ProjectSchema.parse((await call("POST", "/v1/projects", "alice", { name: "Routes", clientProjectId: "routes" })).body).id;
      await call("GET", "/v1/me", "bob");
      await call("PUT", `/v1/projects/${projectId}/members/bob`, "alice", { role: "viewer" });
      await call("GET", "/v1/me", "charlie");
      await call("PUT", `/v1/projects/${projectId}/members/charlie`, "alice", { role: "member" });
      const item = WorkItemSchema.parse((await call("POST", `/v1/projects/${projectId}/work`, "alice", {
        title: "outside work", description: "", priority: 0, clientItemId: "outside", dependencies: [], state: "ready",
      })).body);
      const path = `/v1/projects/${projectId}/work/${item.id}/record`;
      const valid = { expectedVersion: item.version, pullRequests: [PR] };

      expect((await call("POST", path, "bob", valid)).status).toBe(403);
      expect((await call("POST", path, "outsider", valid)).status).toBe(404);
      for (const bad of [
        { ...valid, pullRequests: ["https://github.com/acme/api/issues/7"] },
        { ...valid, pullRequests: ["http://github.com/acme/api/pull/7"] },
        { ...valid, pullRequests: ["https://gitlab.com/acme/api/pull/7"] },
        { ...valid, pullRequests: ["https://github.com/acme/api/pull/0"] },
        { ...valid, pullRequests: [] },
        { ...valid, pullRequests: Array.from({ length: 21 }, (_, index) => `https://github.com/acme/api/pull/${index + 1}`) },
        { ...valid, note: "x".repeat(2001) },
        { ...valid, extra: true },
        { pullRequests: [PR] },
      ]) {
        expect((await call("POST", path, "charlie", bad)).status).toBe(400);
      }
      const conflict = await call("POST", path, "charlie", { ...valid, expectedVersion: item.version + 1 });
      expect(conflict.status).toBe(409);
      expect(conflict.body).toMatchObject({ error: { code: "version_conflict" } });

      const recorded = await call("POST", path, "charlie", { ...valid, pullRequests: [` ${PR} `], note: "Done by hand." });
      expect(recorded.status).toBe(200);
      expect(WorkItemSchema.parse(recorded.body)).toMatchObject({ id: item.id, state: "done", cause: "recorded" });
      const detail = WorkItemDetailSchema.parse((await call("GET", `/v1/projects/${projectId}/work/${item.id}`, "bob")).body);
      expect(detail.submission).toMatchObject({ kind: "external", ref: "charlie", pullRequests: [{ url: PR, repository: "acme/api", number: 7 }] });
      const again = await call("POST", path, "charlie", { ...valid, expectedVersion: detail.version });
      expect(again.status).toBe(409);
      expect(again.body).toMatchObject({ error: { code: "invalid_transition" } });
      const comments = (await call("GET", `/v1/projects/${projectId}/work/${item.id}/comments`, "bob")).body as { items: { author: string; text: string }[] };
      expect(comments.items).toEqual([expect.objectContaining({ author: "charlie", text: "Done by hand." })]);
    } finally {
      await db.close();
    }
  });
});
