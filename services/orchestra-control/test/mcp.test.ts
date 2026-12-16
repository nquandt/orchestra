import { describe, expect, test } from "bun:test";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from "jose";
import { EntraAuth, SAND_RELAY_ROLE } from "../src/auth.ts";
import { createApp } from "../src/app.ts";
import { parseSettings } from "../src/config.ts";
import { openTestDb } from "./test-db.ts";
import { migrate } from "../src/schema.ts";
import { OrchestraStore } from "../src/store.ts";
import { environment, RELAY_AUDIENCE, SAND_APP, TENANT } from "./relay-fixture.ts";

const ok = (reply: { status: number; body: any }) => {
  expect(reply.status).toBe(200);
  expect(reply.body.error).toBeUndefined();
  expect(reply.body.result.isError).toBeUndefined();
  return reply.body.result.structuredContent;
};
const toolError = (reply: { status: number; body: any }) => {
  expect(reply.status).toBe(200);
  expect(reply.body.result.isError).toBe(true);
  return reply.body.result.structuredContent.code as string;
};

describe("agent tools over the Sand relay", () => {
  test("initialize, notifications, ping, methods and tools/list for each kind", async () => {
    const e = await environment();
    try {
      const { thread, session } = await e.createThread("mcp-thread-0001");
      const init = await e.mcp(session, { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "t", version: "1" } } });
      expect(init.status).toBe(200);
      expect(init.body.result).toMatchObject({ protocolVersion: "2025-03-26", capabilities: { tools: { listChanged: false } }, serverInfo: { name: "orchestra" } });
      const unknownVersion = await e.mcp(session, { jsonrpc: "2.0", id: 2, method: "initialize", params: { protocolVersion: "1999-01-01" } });
      expect(unknownVersion.body.result.protocolVersion).toBe("2025-06-18");
      const notified = await e.mcp(session, { jsonrpc: "2.0", method: "notifications/initialized" });
      expect(notified.status).toBe(202);
      expect((await e.mcp(session, { jsonrpc: "2.0", id: 3, method: "ping" })).body.result).toEqual({});
      expect((await e.mcp(session, { jsonrpc: "2.0", id: 4, method: "resources/list" })).body.error.code).toBe(-32601);
      expect((await e.mcp(session, [{ jsonrpc: "2.0", id: 5, method: "ping" }])).status).toBe(400);
      expect((await e.mcp(session, null, { method: "GET" })).status).toBe(405);
      expect((await e.tool(session, "no_such_tool", {})).body.error.code).toBe(-32602);

      const leadTools = (await e.mcp(session, { jsonrpc: "2.0", id: 6, method: "tools/list" })).body.result.tools;
      expect(leadTools.map((tool: { name: string }) => tool.name)).toEqual([
        "work_create", "work_update", "work_comment", "work_get", "work_list", "memory_add", "memory_list", "lead_delegate", "lead_steer", "lead_delegation_get", "thread_rename",
        "canvas_propose",
      ]);
      const list = leadTools.find((tool: { name: string }) => tool.name === "work_list");
      expect(list.inputSchema).toMatchObject({ type: "object", additionalProperties: false });
      expect(list.inputSchema.required).toBeUndefined();
      const create = leadTools.find((tool: { name: string }) => tool.name === "work_create");
      expect(create.inputSchema).toMatchObject({ type: "object", additionalProperties: false });
      expect(create.inputSchema.required).toEqual(["clientId", "title"]);

      const delegation = ok(await e.tool(session, "lead_delegate", { clientId: "delegate-0001", title: "Child task", prompt: "Do the child task." }));
      await e.lead.tick();
      const child = e.sand.sessionWith("orchestra.delegation", delegation.id);
      expect(child.labels["orchestra.thread"]).toBe(thread.id);
      const childTools = (await e.mcp(child, { jsonrpc: "2.0", id: 7, method: "tools/list" })).body.result.tools;
      expect(childTools.map((tool: { name: string }) => tool.name)).toEqual(["work_create", "work_update", "work_comment", "work_get", "memory_add", "memory_list"]);

      const item = await e.readyItem("dispatch-item-0001");
      await e.dispatch.start(e.owner, e.project.id, item.id);
      const dispatched = e.sand.sessionWith("orchestra.item", item.id);
      const dispatchTools = (await e.mcp(dispatched, { jsonrpc: "2.0", id: 8, method: "tools/list" })).body.result.tools;
      expect(dispatchTools.map((tool: { name: string }) => tool.name)).toEqual(["work_create", "work_update", "work_comment", "work_get", "memory_add", "memory_list"]);
    } finally {
      await e.close();
    }
  });

  test("the lead of a quick thread has no work item and creates one when asked", async () => {
    const e = await environment();
    try {
      const { thread, session } = await e.createThread("mcp-quick-0001", "quick");
      expect(thread.workItemId).toBeNull();
      expect(session.labels["orchestra.work"]).toBeUndefined();
      expect(await e.work.list(e.owner, e.project.id)).toEqual([]);
      const capability = await e.db.get<{ item_id: string | null }>("SELECT item_id FROM agent_capabilities WHERE kind = 'lead' AND ref_id = ?", thread.id);
      expect(capability).toEqual({ item_id: null });
      ok(await e.tool(session, "memory_list", {}));
      expect(await e.db.all("SELECT item_id FROM agent_work_links WHERE session_id = ?", session.sessionId)).toEqual([]);

      const created = ok(await e.tool(session, "work_create", { clientId: "quick-create-0001", title: "Asked for" }));
      expect(created).toMatchObject({ title: "Asked for", state: "proposed" });
      expect(ok(await e.tool(session, "work_get", { itemId: created.id })).id).toBe(created.id);
      ok(await e.tool(session, "work_comment", { clientId: "quick-comment-0001", itemId: created.id, text: "Made on request." }));
      expect((await e.work.list(e.owner, e.project.id)).map((item) => item.id)).toEqual([created.id]);
    } finally {
      await e.close();
    }
  });

  test("each lead tool, with lead limits", async () => {
    const e = await environment();
    try {
      const { thread, session } = await e.createThread("mcp-thread-0002");
      const proposed = ok(await e.tool(session, "work_create", { clientId: "create-0001", title: "Follow-up" }));
      expect(proposed).toMatchObject({ title: "Follow-up", state: "proposed" });
      expect(toolError(await e.tool(session, "work_create", { clientId: "create-0002", title: "Claim it", status: "in_work" }))).toBe("forbidden");

      const current = ok(await e.tool(session, "work_get", { itemId: thread.workItemId }));
      expect(current.id).toBe(thread.workItemId);
      const renamed = ok(await e.tool(session, "work_update", { clientId: "update-0001", itemId: thread.workItemId, expectedVersion: current.version, title: "New title" }));
      expect(renamed).toMatchObject({ title: "New title", version: current.version + 1 });
      expect(toolError(await e.tool(session, "work_update", { clientId: "update-0002", itemId: thread.workItemId, expectedVersion: current.version, title: "Stale" }))).toBe("version_conflict");
      expect(toolError(await e.tool(session, "work_update", { clientId: "update-0003", itemId: thread.workItemId, expectedVersion: 1 }))).toBe("invalid_input");

      const comment = ok(await e.tool(session, "work_comment", { clientId: "comment-0001", itemId: thread.workItemId, text: "Progress note." }));
      expect(comment).toMatchObject({ itemId: thread.workItemId, text: "Progress note.", sessionId: session.sessionId });
      ok(await e.tool(session, "work_comment", { clientId: "comment-0002", itemId: proposed.id, text: "On my own item." }));
      const other = await e.readyItem("not-linked-0001");
      expect(toolError(await e.tool(session, "work_comment", { clientId: "comment-0006", itemId: other.id, text: "Not linked." }))).toBe("forbidden");
      expect(toolError(await e.tool(session, "work_update", { clientId: "update-0004", itemId: other.id, expectedVersion: other.version, title: "No" }))).toBe("forbidden");
      const memory = ok(await e.tool(session, "memory_add", { clientId: "memory-0001", text: "The build uses bun." }));
      expect(memory).toMatchObject({ text: "The build uses bun." });
      expect(toolError(await e.tool(session, "memory_add", { clientId: "memory-0002", text: `token ghp_${"x".repeat(36)}` }))).toBe("secret_detected");

      const titled = ok(await e.tool(session, "thread_rename", { clientId: "rename-0001", title: "Renamed thread" }));
      expect(titled).toMatchObject({ id: thread.id, title: "Renamed thread" });

      const delegation = ok(await e.tool(session, "lead_delegate", { clientId: "delegate-0002", title: "Child", prompt: "Child brief." }));
      expect(delegation).toMatchObject({ threadId: thread.id, title: "Child" });
      await e.lead.tick();
      const detail = ok(await e.tool(session, "lead_delegation_get", { delegationId: delegation.id }));
      expect(detail).toMatchObject({ id: delegation.id, state: "running", prompt: "Child brief.", pullRequests: [] });
      // The child session opens a pull request (Sand: the release after 0.35.0): the lead reads it with lead_delegation_get.
      e.sand.feedEvents.push({
        cursor: (e.sand.feedEvents.at(-1)?.cursor ?? 0) + 1, sessionId: detail.childSessionId, type: "pull_request.opened",
        labels: { "orchestra.project": e.project.id, "orchestra.thread": thread.id, "orchestra.delegation": delegation.id },
        at: e.now().toISOString(),
        pullRequest: {
          host: "github.com", repository: "acme/api", number: 12, url: "https://github.com/acme/api/pull/12",
          head: `orchestra/${delegation.workItemId}/child`, base: "main", draft: false, sandboxId: "sbx-child",
        },
      });
      await e.dispatch.consumeEventsOnce();
      const childPullRequests = [{
        url: "https://github.com/acme/api/pull/12", repository: "acme/api", number: 12,
        head: `orchestra/${delegation.workItemId}/child`, base: "main", draft: false,
      }];
      expect(ok(await e.tool(session, "lead_delegation_get", { delegationId: delegation.id })).pullRequests).toEqual(childPullRequests);
      expect((await e.lead.getThread(e.owner, thread.id)).children.find((child) => child.id === delegation.id)?.pullRequests).toEqual(childPullRequests);
      const steered = ok(await e.tool(session, "lead_steer", { clientId: "steer-0001", delegationId: delegation.id, text: "Also add tests." }));
      expect(steered).toMatchObject({ delegationId: delegation.id });
      // The lead may comment on the item of its child.
      ok(await e.tool(session, "work_comment", { clientId: "comment-0003", itemId: delegation.workItemId, text: "Child note." }));
      expect(toolError(await e.tool(session, "lead_delegation_get", { delegationId: "ld_unknown" }))).toBe("not_found");
    } finally {
      await e.close();
    }
  });

  test("memory_list and GET /v1/projects/{id}/memory page the project memory for members", async () => {
    const e = await environment();
    try {
      const { session } = await e.createThread("mcp-thread-memory");
      expect(ok(await e.tool(session, "memory_list", {}))).toEqual({ items: [], next: null });
      for (const n of [1, 2, 3]) {
        ok(await e.tool(session, "memory_add", { clientId: `memory-list-000${n}`, text: `Note ${n}.` }));
        e.advance(1000);
      }
      const first = ok(await e.tool(session, "memory_list", { limit: 2 }));
      expect(first.items.map((entry: { text: string }) => entry.text)).toEqual(["Note 3.", "Note 2."]);
      expect(first.next).toBe(first.items[1].id);
      const second = ok(await e.tool(session, "memory_list", { limit: 2, before: first.next }));
      expect(second.items.map((entry: { text: string }) => entry.text)).toEqual(["Note 1."]);
      expect(second.next).toBeNull();
      expect(toolError(await e.tool(session, "memory_list", { before: "mem_unknown" }))).toBe("invalid_input");
      expect(toolError(await e.tool(session, "memory_list", { limit: 51 }))).toBe("invalid_input");

      const path = `/v1/projects/${e.project.id}/memory`;
      const page = await e.call("GET", `${path}?limit=2`, "alice");
      expect(page.status).toBe(200);
      expect(page.body).toEqual(first);
      expect(page.body.items[0]).toMatchObject({ projectId: e.project.id, author: "alice", sessionId: session.sessionId, text: "Note 3." });
      expect((await e.call("GET", `${path}?before=${first.next}`, "alice")).body).toEqual(second);
      expect((await e.call("GET", path, "alice")).body.items).toHaveLength(3);
      expect((await e.call("GET", `${path}?limit=0`, "alice")).status).toBe(400);
      expect((await e.call("GET", `${path}?limit=101`, "alice")).status).toBe(400);
      expect((await e.call("GET", `${path}?before=mem_unknown`, "alice")).status).toBe(400);

      // Not a member: the project is not found. A viewer reads the memory.
      await e.call("GET", "/v1/me", "bob");
      expect((await e.call("GET", path, "bob")).status).toBe(404);
      await e.store.setMember(e.owner, e.project.id, "bob", "viewer");
      expect((await e.call("GET", path, "bob")).body.items).toHaveLength(3);
      expect((await e.call("GET", "/v1/projects/no-such-project/memory", "alice")).status).toBe(404);
    } finally {
      await e.close();
    }
  });

  test("work_list reads the board of the session's own project", async () => {
    const e = await environment();
    try {
      const { thread, session } = await e.createThread("mcp-thread-list");
      // Another project of the same person: never listed, and the arguments cannot name a project.
      const { project: other } = await e.store.createProject(e.owner, { name: "Other", clientProjectId: "other-project" });
      await e.work.create(e.owner, other.id, { title: "Other ready", description: "", priority: 0, clientItemId: "other-0001", dependencies: [] });
      e.advance(1000);
      const ready = await e.readyItem("list-ready-0001");
      e.advance(1000);
      const proposed = await e.work.create(e.owner, e.project.id, { title: "Proposed idea", description: "A long brief.", priority: 0, clientItemId: "list-proposed-0001", dependencies: [] });
      e.advance(1000);
      const newest = await e.readyItem("list-ready-0002");

      const all = ok(await e.tool(session, "work_list", {}));
      expect(all.items.map((item: { id: string }) => item.id)).toEqual([newest.id, proposed.id, ready.id, thread.workItemId]);
      expect(all.next).toBeNull();
      expect(all.items[0]).toEqual({
        id: newest.id, title: newest.title, state: "ready", priority: 0, assignee: null,
        labels: [], sponsorUserId: null, agentAssignee: null, updatedAt: newest.updatedAt, pullRequests: 0,
      });
      expect(all.items.find((item: { id: string }) => item.id === thread.workItemId)).toMatchObject({ state: "in_work", assignee: session.sessionId });
      expect(JSON.stringify(all)).not.toContain("A long brief.");
      expect(toolError(await e.tool(session, "work_list", { projectId: other.id }))).toBe("invalid_input");

      // The state filter: one state or a list; the title query.
      expect(ok(await e.tool(session, "work_list", { state: "ready" })).items.map((item: { id: string }) => item.id)).toEqual([newest.id, ready.id]);
      expect(ok(await e.tool(session, "work_list", { state: ["proposed", "in_work"] })).items.map((item: { id: string }) => item.id))
        .toEqual([proposed.id, thread.workItemId]);
      expect(ok(await e.tool(session, "work_list", { state: "done" })).items).toEqual([]);
      expect(toolError(await e.tool(session, "work_list", { state: "doing" }))).toBe("invalid_input");
      expect(ok(await e.tool(session, "work_list", { query: "IDEA" })).items.map((item: { id: string }) => item.id)).toEqual([proposed.id]);

      // The limit (default 50, at most 200) and the cursor.
      const first = ok(await e.tool(session, "work_list", { limit: 3 }));
      expect(first.items.map((item: { id: string }) => item.id)).toEqual([newest.id, proposed.id, ready.id]);
      const second = ok(await e.tool(session, "work_list", { limit: 3, cursor: first.next }));
      expect(second).toEqual({ items: [expect.objectContaining({ id: thread.workItemId })], next: null });
      expect(toolError(await e.tool(session, "work_list", { cursor: "not a cursor" }))).toBe("invalid_input");
      expect(toolError(await e.tool(session, "work_list", { limit: 0 }))).toBe("invalid_input");
      expect(toolError(await e.tool(session, "work_list", { limit: 201 }))).toBe("invalid_input");
      for (let n = 0; n < 60; n++) await e.work.create(e.owner, e.project.id, { title: `Bulk ${n}`, description: "", priority: 0, clientItemId: `list-bulk-${n}`, dependencies: [] });
      const page = ok(await e.tool(session, "work_list", {}));
      expect(page.items).toHaveLength(50);
      expect(page.next).not.toBeNull();
      expect(ok(await e.tool(session, "work_list", { limit: 200 })).items).toHaveLength(64);

      // A viewer still reads the board (as GET /v1/projects/{id}/work), but cannot change work; a person who left gets not_found.
      await e.db.run("UPDATE project_members SET role = 'viewer' WHERE project_id = ? AND user_id = ?", e.project.id, "alice");
      expect(ok(await e.tool(session, "work_list", { state: "ready" })).items).toHaveLength(2);
      expect(toolError(await e.tool(session, "work_create", { clientId: "list-create-0001", title: "No" }))).toBe("forbidden");
      await e.db.run("DELETE FROM project_members WHERE project_id = ? AND user_id = ?", e.project.id, "alice");
      expect(toolError(await e.tool(session, "work_list", {}))).toBe("not_found");
    } finally {
      await e.close();
    }
  });

  test("child and dispatch tools; a child cannot use lead tools", async () => {
    const e = await environment();
    try {
      const { session } = await e.createThread("mcp-thread-0003");
      const delegation = ok(await e.tool(session, "lead_delegate", { clientId: "delegate-0003", title: "Child", prompt: "Child brief." }));
      await e.lead.tick();
      const child = e.sand.sessionWith("orchestra.delegation", delegation.id);
      expect(toolError(await e.tool(child, "lead_delegate", { clientId: "delegate-0004", title: "Grandchild", prompt: "No." }))).toBe("forbidden");
      expect(toolError(await e.tool(child, "thread_rename", { clientId: "rename-0002", title: "No" }))).toBe("forbidden");
      expect(toolError(await e.tool(child, "lead_steer", { clientId: "steer-0002", delegationId: delegation.id, text: "No" }))).toBe("forbidden");
      expect(toolError(await e.tool(child, "work_list", {}))).toBe("forbidden");
      ok(await e.tool(child, "work_comment", { clientId: "comment-0004", itemId: delegation.workItemId, text: "Child at work." }));
      const claimed = ok(await e.tool(child, "work_create", { clientId: "create-0003", title: "Split-off", status: "in_work" }));
      expect(claimed.item).toMatchObject({ state: "in_work", claimHolder: child.sessionId });

      const item = await e.readyItem("dispatch-item-0002");
      await e.dispatch.start(e.owner, e.project.id, item.id);
      const dispatched = e.sand.sessionWith("orchestra.item", item.id);
      const got = ok(await e.tool(dispatched, "work_get", { itemId: item.id }));
      expect(got.state).toBe("in_work");
      ok(await e.tool(dispatched, "work_comment", { clientId: "comment-0005", itemId: item.id, text: "Dispatch note." }));
      ok(await e.tool(dispatched, "memory_add", { clientId: "memory-0003", text: "Dispatch memory." }));
      expect(toolError(await e.tool(dispatched, "lead_delegation_get", { delegationId: delegation.id }))).toBe("forbidden");
    } finally {
      await e.close();
    }
  });

  test("a retry with the same clientId returns the stored result; other arguments are a conflict", async () => {
    const e = await environment();
    try {
      const { session } = await e.createThread("mcp-thread-0004");
      const first = ok(await e.tool(session, "work_create", { clientId: "retry-0001", title: "Once" }));
      const again = ok(await e.tool(session, "work_create", { clientId: "retry-0001", title: "Once" }));
      expect(again).toEqual(first);
      const parallel = await Promise.all([1, 2, 3].map(() => e.tool(session, "memory_add", { clientId: "retry-0002", text: "Same entry." })));
      const ids = new Set(parallel.map((reply) => ok(reply).id));
      expect(ids.size).toBe(1);
      expect(toolError(await e.tool(session, "work_create", { clientId: "retry-0001", title: "Other" }))).toBe("conflict");
      expect(toolError(await e.tool(session, "memory_add", { clientId: "retry-0001", text: "Other tool" }))).toBe("conflict");
      const items = await e.db.all<{ id: string }>("SELECT id FROM work_items WHERE title = 'Once'");
      expect(items).toHaveLength(1);
      expect(toolError(await e.tool(session, "work_create", { title: "No client id" }))).toBe("invalid_input");
      expect(toolError(await e.tool(session, "work_create", { clientId: "x", title: "Short id" }))).toBe("invalid_input");
    } finally {
      await e.close();
    }
  });

  test("revoked and expired capabilities are refused", async () => {
    const e = await environment();
    try {
      const { thread, session } = await e.createThread("mcp-thread-0005");
      const delegation = ok(await e.tool(session, "lead_delegate", { clientId: "delegate-0005", title: "Child", prompt: "Child brief." }));
      await e.lead.tick();
      const child = e.sand.sessionWith("orchestra.delegation", delegation.id);
      ok(await e.tool(child, "work_get", { itemId: delegation.workItemId }));
      expect((await e.call("POST", `/v1/lead/delegations/${delegation.id}/stop`, "alice", {})).status).toBe(200);
      const stopped = await e.tool(child, "work_get", { itemId: delegation.workItemId });
      expect(stopped.status).toBe(403);
      expect(stopped.body.error.data.code).toBe("revoked");

      // A child capability has a fixed TTL.
      const second = ok(await e.tool(session, "lead_delegate", { clientId: "delegate-0006", title: "Child 2", prompt: "Brief 2." }));
      await e.lead.tick();
      const child2 = e.sand.sessionWith("orchestra.delegation", second.id);
      ok(await e.tool(child2, "work_get", { itemId: second.workItemId }));
      e.advance(13 * 60 * 60_000);
      // The lead renews on use; the child does not.
      ok(await e.tool(session, "work_get", { itemId: thread.workItemId }));
      expect((await e.tool(child2, "work_get", { itemId: second.workItemId })).body.error.data.code).toBe("expired");

      expect((await e.call("POST", `/v1/lead/threads/${thread.id}/archive`, "alice", {})).status).toBe(200);
      const archived = await e.tool(session, "work_get", { itemId: thread.workItemId });
      expect(archived.status).toBe(403);
      expect(archived.body.error.data.code).toBe("revoked");
    } finally {
      await e.close();
    }
  });

  test("Sand session events revoke the pinned capability; a paused lead keeps it", async () => {
    const e = await environment();
    try {
      const { thread, session } = await e.createThread("mcp-thread-0006");
      e.sand.emit(session.sessionId, session.labels, "session.stopped", "paused");
      await e.dispatch.consumeEventsOnce();
      ok(await e.tool(session, "work_get", { itemId: thread.workItemId }));

      const item = await e.readyItem("dispatch-item-0003");
      await e.dispatch.start(e.owner, e.project.id, item.id);
      const dispatched = e.sand.sessionWith("orchestra.item", item.id);
      ok(await e.tool(dispatched, "work_get", { itemId: item.id }));
      e.sand.emit(dispatched.sessionId, dispatched.labels, "sandbox.lost");
      await e.dispatch.consumeEventsOnce();
      expect((await e.tool(dispatched, "work_get", { itemId: item.id })).body.error.data.code).toBe("revoked");

      e.sand.emit(session.sessionId, session.labels, "session.deleted");
      await e.dispatch.consumeEventsOnce();
      expect((await e.tool(session, "work_get", { itemId: thread.workItemId })).body.error.data.code).toBe("revoked");
    } finally {
      await e.close();
    }
  });

  test("the relay token, the labels, the person and the session are checked", async () => {
    const e = await environment();
    try {
      const { thread, session } = await e.createThread("mcp-thread-0007");
      const get = (headers: Record<string, unknown>) => e.tool(session, "work_get", { itemId: thread.workItemId }, headers);
      expect((await get({ token: await e.sign({}, { audience: "api://other-app" }) })).status).toBe(401);
      expect((await get({ token: await e.sign({ azp: "44444444-4444-4444-4444-444444444444" }) })).status).toBe(401);
      expect((await get({ token: await e.sign({ azp: undefined, appid: SAND_APP }) })).status).toBe(200);
      expect((await get({ token: await e.sign({ roles: ["Other.Role"] }) })).status).toBe(401);
      expect((await get({ token: await e.sign({ idtyp: "user" }) })).status).toBe(401);
      // Entra sends idtyp only as an optional claim: a managed identity's token without it has no scp and oid = sub.
      expect((await get({ token: await e.sign({ idtyp: undefined, oid: "sand-mi", sub: "sand-mi" }) })).status).toBe(200);
      expect((await get({ token: await e.sign({ idtyp: undefined, oid: "sand-mi", sub: "other" }) })).status).toBe(401);
      expect((await get({ token: await e.sign({ idtyp: undefined, oid: "sand-mi" }) })).status).toBe(401);
      expect((await get({ token: await e.sign({ idtyp: undefined, oid: "sand-mi", sub: "sand-mi", scp: "user_impersonation" }) })).status).toBe(401);
      expect((await get({ token: await e.sign({ tid: "55555555-5555-5555-5555-555555555555" }) })).status).toBe(401);
      expect((await get({ token: await e.sign({}, { issuer: "https://login.microsoftonline.com/55555555-5555-5555-5555-555555555555/v2.0" }) })).status).toBe(401);
      expect((await get({ token: "dev:alice" })).status).toBe(401);

      const missing = await get({ labels: null });
      expect(missing.status).toBe(403);
      expect(missing.body.error.data.code).toBe("missing_labels");
      expect((await get({ labels: JSON.stringify({ "orchestra.project": e.project.id }) })).body.error.data.code).toBe("missing_labels");
      expect((await get({ labels: "not json" })).body.error.data.code).toBe("missing_labels");
      expect((await get({ labels: JSON.stringify({ ...session.labels, "orchestra.thread": "lt_unknown" }) })).body.error.data.code).toBe("no_capability");
      expect((await get({ user: "bob" })).body.error.data.code).toBe("wrong_person");
      expect((await get({ session: "sand-session-other" })).body.error.data.code).toBe("wrong_session");
      expect((await get({ user: "mallory" })).status).toBe(403);

      ok(await get({}));
      e.allowed.delete("alice");
      const removed = await get({});
      expect(removed.status).toBe(403);
      expect(removed.body.error.data.code).toBe("forbidden");
    } finally {
      await e.close();
    }
  });

  test("the endpoint is off without relay settings", async () => {
    const e = await environment({ relay: false });
    try {
      const { session } = await e.createThread("mcp-thread-0008");
      expect((await e.mcp(session, { jsonrpc: "2.0", id: 1, method: "ping" })).status).toBe(404);
    } finally {
      await e.close();
    }
    expect(parseSettings({ ORCHESTRA_DEV_AUTH: "1" }).relay).toBeNull();
    expect(() => parseSettings({ ORCHESTRA_DEV_AUTH: "1", ORCHESTRA_SAND_RELAY_AUDIENCE: RELAY_AUDIENCE })).toThrow();
    expect(() => parseSettings({ ORCHESTRA_DEV_AUTH: "1", ORCHESTRA_SAND_RELAY_AUDIENCE: RELAY_AUDIENCE, ORCHESTRA_SAND_RELAY_CALLER: SAND_APP })).toThrow();
    expect(parseSettings({
      ORCHESTRA_ENTRA_TENANT_ID: TENANT, ORCHESTRA_ENTRA_CLIENT_ID: "66666666-6666-6666-6666-666666666666",
      ORCHESTRA_ALLOWED_USERS: JSON.stringify(["77777777-7777-7777-7777-777777777777"]),
      ORCHESTRA_SAND_RELAY_AUDIENCE: RELAY_AUDIENCE, ORCHESTRA_SAND_RELAY_CALLER: SAND_APP,
    }).relay).toEqual({ tenantId: TENANT, audience: RELAY_AUDIENCE, callerAppId: SAND_APP });
  });

  test("a relay token is refused on /v1, also when its audience is the Orchestra app", async () => {
    const { publicKey, privateKey } = await generateKeyPair("RS256");
    const jwk = { ...(await exportJWK(publicKey)), kid: "k", alg: "RS256" };
    const orchestraApp = "66666666-6666-6666-6666-666666666666";
    const person = "77777777-7777-7777-7777-777777777777";
    const db = openTestDb();
    await migrate(db);
    const auth = new EntraAuth({ tenantId: TENANT, clientId: orchestraApp, scope: "user_impersonation" }, new Set([person]), createLocalJWKSet({ keys: [jwk] }));
    const handle = createApp({ store: new OrchestraStore(db), auth, webConfig: { mode: "dev" } });
    const relayToken = await new SignJWT({ tid: TENANT, azp: SAND_APP, idtyp: "app", roles: [SAND_RELAY_ROLE], oid: person })
      .setProtectedHeader({ alg: "RS256", kid: "k" })
      .setIssuer(`https://login.microsoftonline.com/${TENANT}/v2.0`)
      .setAudience(`api://${orchestraApp}`)
      .setIssuedAt().setExpirationTime("1h").sign(privateKey);
    const response = await handle(new Request("http://localhost/v1/me", { headers: { authorization: `Bearer ${relayToken}`, "x-sand-user": person } }));
    expect(response.status).toBe(401);
    db.close();
  });
});
