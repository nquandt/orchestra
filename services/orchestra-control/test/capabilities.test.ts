import { describe, expect, test } from "bun:test";
import {
  bindCapabilitySession,
  CapabilityError,
  FIXED_TTL_MS,
  issueCapability,
  LEAD_TTL_MS,
  parseRelayLabels,
  resolveCapability,
  revokeForSandEvent,
  type CapabilityRow,
} from "../src/capabilities.ts";
import { environment } from "./relay-fixture.ts";

const rows = (e: Awaited<ReturnType<typeof environment>>, kind: string, refId: string) =>
  e.db.all<CapabilityRow>("SELECT * FROM agent_capabilities WHERE kind = ? AND ref_id = ? ORDER BY created_at, id", kind, refId);

async function refusal(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof CapabilityError) return error.code;
    throw error;
  }
  return "none";
}

describe("agent capabilities", () => {
  test("a lead thread, its children and a dispatch each get one capability before the Sand create call", async () => {
    const e = await environment();
    try {
      const { thread, session } = await e.createThread("cap-thread-0001");
      const [leadCap] = await rows(e, "lead", thread.id);
      expect(leadCap).toMatchObject({
        project_id: e.project.id, person_id: "alice", thread_id: thread.id, item_id: thread.workItemId,
        sand_session_id: session.sessionId, revoked_at: null,
      });
      expect(JSON.parse(leadCap!.tools)).toContain("lead_delegate");
      expect(Date.parse(leadCap!.expires_at) - e.now().getTime()).toBe(LEAD_TTL_MS);

      const delegation = await e.lead.delegate(e.owner, thread.id, "cap-delegate-0001", { title: "Child", prompt: "Brief." });
      await e.lead.tick();
      const [childCap] = await rows(e, "child", delegation.id);
      const child = e.sand.sessionWith("orchestra.delegation", delegation.id);
      expect(childCap).toMatchObject({ thread_id: thread.id, item_id: delegation.workItemId, sand_session_id: child.sessionId });
      expect(JSON.parse(childCap!.tools)).not.toContain("lead_delegate");
      expect(Date.parse(childCap!.expires_at) - e.now().getTime()).toBe(FIXED_TTL_MS);
      // The child session is linked to its item, so work tools pass the link check.
      const link = await e.db.get("SELECT 1 AS ok FROM agent_work_links WHERE session_id = ? AND item_id = ?", child.sessionId, delegation.workItemId);
      expect(link).toBeTruthy();

      const item = await e.readyItem("cap-dispatch-0001");
      const started = await e.dispatch.start(e.owner, e.project.id, item.id);
      const [dispatchCap] = await rows(e, "dispatch", started.id);
      expect(dispatchCap).toMatchObject({ item_id: item.id, sand_session_id: e.sand.sessionWith("orchestra.item", item.id).sessionId });
    } finally {
      await e.close();
    }
  });

  test("issue is idempotent for a try; a new try replaces the old one; a revoke is final", async () => {
    const e = await environment();
    try {
      const at = e.now().toISOString();
      const input = { kind: "dispatch" as const, refId: "dsp_1", projectId: e.project.id, personId: "alice", itemId: null, attempt: "try-1" };
      const first = await e.db.tx((tx) => issueCapability(tx, input, at));
      expect(await e.db.tx((tx) => issueCapability(tx, input, at))).toBe(first);
      expect(await rows(e, "dispatch", "dsp_1")).toHaveLength(1);
      await bindCapabilitySession(e.db, input, "s-1", at);
      await bindCapabilitySession(e.db, input, "s-1", at);
      expect((await rows(e, "dispatch", "dsp_1"))[0]!.revoked_at).toBeNull();

      const second = await e.db.tx((tx) => issueCapability(tx, { ...input, attempt: "try-2" }, at));
      const after = await rows(e, "dispatch", "dsp_1");
      expect(after.find((row) => row.id === first)).toMatchObject({ revoke_reason: "replaced" });
      expect(after.find((row) => row.id === second)!.revoked_at).toBeNull();
      // Issuing the old try again does not bring it back.
      await e.db.tx((tx) => issueCapability(tx, input, at));
      expect((await rows(e, "dispatch", "dsp_1")).find((row) => row.id === first)!.revoked_at).not.toBeNull();

      // A second session for the same try revokes it.
      await bindCapabilitySession(e.db, { ...input, attempt: "try-2" }, "s-2", at);
      await bindCapabilitySession(e.db, { ...input, attempt: "try-2" }, "s-3", at);
      expect((await rows(e, "dispatch", "dsp_1")).find((row) => row.id === second)).toMatchObject({ revoke_reason: "session_mismatch" });
    } finally {
      await e.close();
    }
  });

  test("resolve pins the session on first use and checks labels, person and expiry", async () => {
    const e = await environment();
    try {
      const at = () => e.now().toISOString();
      const input = { kind: "child" as const, refId: "ld_1", projectId: e.project.id, personId: "alice", threadId: "lt_1", itemId: null, attempt: "a" };
      await e.db.tx((tx) => issueCapability(tx, input, at()));
      const labels = { "orchestra.project": e.project.id, "orchestra.thread": "lt_1", "orchestra.delegation": "ld_1" };
      expect(await refusal(resolveCapability(e.db, { user: "alice", session: "s-1", labels: {} }, at()))).toBe("missing_labels");
      expect(await refusal(resolveCapability(e.db, { user: "alice", session: "s-1", labels: { ...labels, "orchestra.thread": "lt_2" } }, at()))).toBe("no_capability");
      expect(await refusal(resolveCapability(e.db, { user: "alice", session: "s-1", labels: { ...labels, "orchestra.project": "prj_other" } }, at()))).toBe("no_capability");
      expect(await refusal(resolveCapability(e.db, { user: "bob", session: "s-1", labels }, at()))).toBe("wrong_person");
      const row = await resolveCapability(e.db, { user: "ALICE", session: "s-1", labels }, at());
      expect(row.sand_session_id).toBe("s-1");
      expect(await refusal(resolveCapability(e.db, { user: "alice", session: "s-2", labels }, at()))).toBe("wrong_session");
      e.advance(FIXED_TTL_MS);
      expect(await refusal(resolveCapability(e.db, { user: "alice", session: "s-1", labels }, at()))).toBe("expired");
      expect(await refusal(resolveCapability(e.db, { user: "alice", session: "s-1", labels: { ...labels, "orchestra.delegation": "ld_none" } }, at()))).toBe("no_capability");

      expect(parseRelayLabels(null)).toBeNull();
      expect(parseRelayLabels("[1]")).toBeNull();
      expect(parseRelayLabels('{"a":1}')).toBeNull();
      expect(parseRelayLabels('{"orchestra.project":"p\\u00e9"}')).toEqual({ "orchestra.project": "pé" });
    } finally {
      await e.close();
    }
  });

  test("thread activity renews a lead; Sand events revoke by session", async () => {
    const e = await environment();
    try {
      const { thread, session } = await e.createThread("cap-thread-0002");
      e.advance(LEAD_TTL_MS - 60_000);
      e.sand.emit(session.sessionId, session.labels, "prompt.done");
      await e.dispatch.consumeEventsOnce();
      const [renewed] = await rows(e, "lead", thread.id);
      expect(Date.parse(renewed!.expires_at) - e.now().getTime()).toBe(LEAD_TTL_MS);

      const at = e.now().toISOString();
      await e.db.tx((tx) => revokeForSandEvent(tx, { type: "prompt.done", sessionId: session.sessionId }, at));
      await e.db.tx((tx) => revokeForSandEvent(tx, { type: "session.stopped", sessionId: session.sessionId, status: "paused" }, at));
      expect((await rows(e, "lead", thread.id))[0]!.revoked_at).toBeNull();
      await e.db.tx((tx) => revokeForSandEvent(tx, { type: "session.stopped", sessionId: session.sessionId, status: "failed" }, at));
      await e.db.tx((tx) => revokeForSandEvent(tx, { type: "sandbox.lost", sessionId: session.sessionId }, at));
      expect((await rows(e, "lead", thread.id))[0]!.revoked_at).toBeNull();
      await e.db.tx((tx) => revokeForSandEvent(tx, { type: "session.deleted", sessionId: session.sessionId }, at));
      expect((await rows(e, "lead", thread.id))[0]).toMatchObject({ revoke_reason: "session.deleted" });
    } finally {
      await e.close();
    }
  });

  test("thread archive revokes the lead and its children; project archive revokes all", async () => {
    const e = await environment();
    try {
      const { thread } = await e.createThread("cap-thread-0003");
      const delegation = await e.lead.delegate(e.owner, thread.id, "cap-delegate-0002", { title: "Child", prompt: "Brief." });
      await e.lead.tick();
      await e.lead.archiveThread(e.owner, thread.id);
      expect((await rows(e, "lead", thread.id))[0]).toMatchObject({ revoke_reason: "thread_archived" });
      expect((await rows(e, "child", delegation.id))[0]!.revoked_at).not.toBeNull();

      const other = await e.createThread("cap-thread-0004");
      const rejected = await e.lead.delegate(e.owner, other.thread.id, "cap-delegate-0003", { title: "Child", prompt: "Brief." });
      await e.lead.tick();
      const item = await e.readyItem("cap-dispatch-0002");
      const started = await e.dispatch.start(e.owner, e.project.id, item.id);
      await e.store.archiveProject(e.owner, e.project.id, "owner_request");
      for (const [kind, ref] of [["lead", other.thread.id], ["child", rejected.id], ["dispatch", started.id]] as const) {
        expect((await rows(e, kind, ref))[0]!.revoked_at).not.toBeNull();
      }
    } finally {
      await e.close();
    }
  });

  test("dispatch end revokes its capability; a viewer loses the write tools", async () => {
    const e = await environment();
    try {
      const item = await e.readyItem("cap-dispatch-0003");
      const started = await e.dispatch.start(e.owner, e.project.id, item.id);
      await e.dispatch.cancel(e.owner, e.project.id, item.id);
      expect((await rows(e, "dispatch", started.id))[0]!.revoke_reason).toMatch(/^dispatch_/);

      await e.call("GET", "/v1/me", "bob");
      await e.store.setMember(e.owner, e.project.id, "bob", "member");
      const bobItem = await e.readyItem("cap-thread-bob1-item");
      const reply = await e.call("POST", `/v1/projects/${e.project.id}/lead/threads`, "bob", {
        clientThreadId: "cap-thread-bob1", title: "Bob", prompt: "Plan.", workItemId: bobItem.id,
      });
      expect(reply.status).toBe(201);
      const session = e.sand.sessionWith("orchestra.thread", reply.body.id);
      const write = { clientId: "viewer-0001", text: "A note." };
      expect((await e.tool(session, "memory_add", write, { user: "bob" })).body.result.isError).toBeUndefined();
      await e.store.setMember(e.owner, e.project.id, "bob", "viewer");
      const refused = await e.tool(session, "memory_add", { clientId: "viewer-0002", text: "Another." }, { user: "bob" });
      expect(refused.body.result.structuredContent.code).toBe("forbidden");
      expect((await e.tool(session, "work_get", { itemId: reply.body.workItemId }, { user: "bob" })).body.result.isError).toBeUndefined();
    } finally {
      await e.close();
    }
  });
});
