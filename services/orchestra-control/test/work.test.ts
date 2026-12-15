import { describe, expect, test } from "bun:test";
import { DevAuth } from "../src/auth.ts";
import { openTestDb } from "./test-db.ts";
import { migrate } from "../src/schema.ts";
import { OrchestraError, OrchestraStore, type Caller } from "../src/store.ts";
import { createApp } from "../src/app.ts";
import { WorkStore } from "../src/work.ts";
import { NeedsYouList, Project as ProjectSchema, WorkItem as WorkItemSchema, WorkReturnLimit as WorkReturnLimitSchema } from "@orchestra/orchestra-contract";
import type { WorkItem } from "@orchestra/orchestra-contract";

const START = Date.parse("2026-11-27T10:00:00.000Z");

async function environment() {
  let clock = START;
  const db = openTestDb();
  await migrate(db);
  const store = new OrchestraStore(db, { now: () => new Date(clock) });
  const work = new WorkStore(db, { now: () => new Date(clock) });
  const owner: Caller = { id: "alice", tenant: "test", login: "alice@test.local" };
  const { project } = await store.createProject(owner, { name: "Work", clientProjectId: "work-project" });
  let nextItem = 0;
  const create = (input: Partial<{ title: string; description: string; priority: number; clientItemId: string; dependencies: string[] }> = {}) =>
    work.create(owner, project.id, {
      title: input.title ?? `item-${nextItem}`,
      description: input.description ?? "",
      priority: input.priority ?? 0,
      clientItemId: input.clientItemId ?? `client-${nextItem++}`,
      dependencies: input.dependencies ?? [],
    });
  return {
    db,
    store,
    work,
    owner,
    projectId: project.id,
    create,
    advance(milliseconds: number) { clock += milliseconds; return new Date(clock); },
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

async function makeReview(work: WorkStore, caller: Caller, item: WorkItem, sessionId = "runner") {
  item = await work.promote(caller, item.id, item.version, "person_promoted");
  const claim = await work.claim(caller, item.id, { sessionId, expectedVersion: item.version });
  return work.submit(caller, item.id, { sessionId, claimNumber: claim.claimNumber });
}

describe("work items on SQLite (V4 WRK conformance port)", () => {
  test("WC-02/03/04/10/18: state moves, final records, dependency gate, and project return limit", async () => {
    const e = await environment();
    try {
      await e.work.setReturnLimit(e.owner, e.projectId, 2);
      let item = await e.create({ title: "return rounds" });
      expect(item.state).toBe("proposed");
      expect(await errorCode(e.work.claim(e.owner, item.id, { sessionId: "runner", expectedVersion: item.version }))).toBe("invalid_transition");
      item = await e.work.promote(e.owner, item.id, item.version, "person_promoted");
      let claim = await e.work.claim(e.owner, item.id, { sessionId: "runner", expectedVersion: item.version });
      expect(claim.claimNumber).toBe(1);
      item = await e.work.release(e.owner, item.id, { sessionId: "runner", claimNumber: claim.claimNumber });
      expect(item.state).toBe("ready");
      claim = await e.work.claim(e.owner, item.id, { sessionId: "runner", expectedVersion: item.version });
      item = await e.work.submit(e.owner, item.id, { sessionId: "runner", claimNumber: claim.claimNumber });
      expect(item.state).toBe("in_review");
      expect(await errorCode(e.work.returnItem(e.owner, item.id, { expectedVersion: item.version, reason: "not_a_reason" }))).toBe("invalid_reason");
      item = await e.work.returnItem(e.owner, item.id, { expectedVersion: item.version, reason: "review_failed" });
      expect(item).toMatchObject({ state: "ready", returns: 1 });
      claim = await e.work.claim(e.owner, item.id, { sessionId: "runner", expectedVersion: item.version });
      item = await e.work.submit(e.owner, item.id, { sessionId: "runner", claimNumber: claim.claimNumber });
      item = await e.work.returnItem(e.owner, item.id, { expectedVersion: item.version, reason: "denied" });
      expect(item).toMatchObject({ state: "proposed", returns: 2, parkedReason: "return_limit", cause: "return_limit" });
      expect((await e.work.get(e.owner, e.projectId, item.id)).transitions.at(-1)).toMatchObject({ from: "in_review", to: "proposed", cause: "return_limit" });
      expect(await e.work.next(e.owner, e.projectId, 10)).toEqual([]);
      e.advance(11 * 60_000);
      await e.work.sweep();
      expect((await e.work.get(e.owner, e.projectId, item.id)).state).toBe("proposed");
      item = await e.work.promote(e.owner, item.id, item.version, "person_promoted");
      expect(item).toMatchObject({ state: "ready", returns: 0, parkedReason: null });
      claim = await e.work.claim(e.owner, item.id, { sessionId: "runner", expectedVersion: item.version });
      item = await e.work.submit(e.owner, item.id, { sessionId: "runner", claimNumber: claim.claimNumber });
      item = await e.work.complete(e.owner, item.id, item.version);
      expect(item.state).toBe("done");
      expect((await e.store.auditOf(e.projectId)).some((row) => row.action === "work_item.moved" && row.target === item.id)).toBe(true);
      expect(await errorCode(e.work.update(e.owner, item.id, { expectedVersion: item.version, title: "done update", description: "", priority: 0 }))).toBe("invalid_state");
      expect(await errorCode(e.work.claim(e.owner, item.id, { sessionId: "runner", expectedVersion: item.version }))).toBe("invalid_transition");
      expect(await errorCode(e.work.promote(e.owner, item.id, item.version, "person_promoted"))).toBe("invalid_transition");
      expect(await errorCode(e.work.cancel(e.owner, item.id, item.version, "again"))).toBe("invalid_transition");

      const cancelled = await e.create({ title: "cancel me" });
      const final = await e.work.cancel(e.owner, cancelled.id, cancelled.version, "person_cancelled");
      expect(final.state).toBe("cancelled");
      expect(await errorCode(e.work.update(e.owner, final.id, { expectedVersion: final.version, title: "no", description: "", priority: 0 }))).toBe("invalid_state");
      expect(await errorCode(e.work.claim(e.owner, final.id, { sessionId: "runner", expectedVersion: final.version }))).toBe("invalid_transition");
      expect(await errorCode(e.work.promote(e.owner, final.id, final.version, "person_promoted"))).toBe("invalid_transition");
      expect(await errorCode(e.work.cancel(e.owner, final.id, final.version, "again"))).toBe("invalid_transition");
      const inWork = await e.create({ title: "cancel during work" });
      const ready = await e.work.promote(e.owner, inWork.id, inWork.version, "person_promoted");
      const activeClaim = await e.work.claim(e.owner, inWork.id, { sessionId: "runner", expectedVersion: ready.version });
      expect((await e.work.cancel(e.owner, inWork.id, activeClaim.item.version, "stop")).state).toBe("cancelled");
      const inReview = await makeReview(e.work, e.owner, await e.create({ title: "cancel during review" }));
      expect((await e.work.cancel(e.owner, inReview.id, inReview.version, "stop")).state).toBe("cancelled");
    } finally {
      await e.close();
    }
  });

  test("WC-12/13/14/63: dependency cycles, project boundaries, 50-link limit, and stable queue order", async () => {
    const e = await environment();
    try {
      const first = await e.create({ title: "first", priority: 2 });
      e.advance(1000);
      const second = await e.create({ title: "second", priority: 1 });
      e.advance(1000);
      const third = await e.create({ title: "third", priority: 1 });
      const blocked = await e.create({ title: "blocked", priority: 0 });
      const blocker = await e.create({ title: "blocker", priority: 4 });
      await e.work.addDependency(e.owner, blocked.id, blocker.id);
      for (const item of [first, second, third, blocked, blocker]) await e.work.promote(e.owner, item.id, item.version, "person_promoted");
      expect((await e.work.next(e.owner, e.projectId, 10)).map((item) => item.title)).toEqual(["second", "third", "first", "blocker"]);
      const secondReady = await e.work.get(e.owner, e.projectId, second.id);
      await e.work.claim(e.owner, second.id, { sessionId: "queue-worker", expectedVersion: secondReady.version });
      expect((await e.work.next(e.owner, e.projectId, 10)).map((item) => item.title)).toEqual(["third", "first", "blocker"]);
      const blockedNow = await e.work.get(e.owner, e.projectId, blocked.id);
      expect(await errorCode(e.work.claim(e.owner, blocked.id, { sessionId: "runner", expectedVersion: blockedNow.version }))).toBe("dependency_open");

      const a = await e.create({ title: "cycle-a" });
      const b = await e.create({ title: "cycle-b" });
      const c = await e.create({ title: "cycle-c" });
      await e.work.addDependency(e.owner, a.id, b.id);
      await e.work.addDependency(e.owner, b.id, c.id);
      expect(await errorCode(e.work.addDependency(e.owner, c.id, a.id))).toBe("cycle_detected");

      const other = await e.store.createProject(e.owner, { name: "Other", clientProjectId: "other-work-project" });
      const otherItem = await e.work.create(e.owner, other.project.id, {
        title: "foreign", description: "", priority: 0, clientItemId: "foreign", dependencies: [],
      });
      expect(await errorCode(e.work.addDependency(e.owner, a.id, otherItem.id))).toBe("cross_project");

      const sources: WorkItem[] = [];
      for (let index = 0; index < 51; index++) sources.push(await e.create({ title: `dep-${index}` }));
      const holder = await e.create({ title: "50 links" });
      for (const dependency of sources.slice(0, 50)) await e.work.addDependency(e.owner, holder.id, dependency.id);
      expect((await e.work.get(e.owner, e.projectId, holder.id)).dependencies).toHaveLength(50);
      expect(await errorCode(e.work.addDependency(e.owner, holder.id, sources[50]!.id))).toBe("limit_reached");
      const cancelledDependency = await e.create({ title: "dependency cancelled later" });
      const waiting = await e.create({ title: "still blocked" });
      await e.work.addDependency(e.owner, waiting.id, cancelledDependency.id);
      await e.work.cancel(e.owner, cancelledDependency.id, cancelledDependency.version, "cancelled dependency");
      const readyWaiting = await e.work.promote(e.owner, waiting.id, waiting.version, "person_promoted");
      expect((await e.work.next(e.owner, e.projectId, 100)).some((candidate) => candidate.id === waiting.id)).toBe(false);
      expect(await errorCode(e.work.claim(e.owner, waiting.id, { sessionId: "runner", expectedVersion: readyWaiting.version }))).toBe("dependency_open");
      const withoutDependency = await e.work.removeDependency(e.owner, waiting.id, cancelledDependency.id);
      expect((await e.work.claim(e.owner, waiting.id, { sessionId: "runner", expectedVersion: withoutDependency.version })).item.state).toBe("in_work");
      const finalDependencyReview = await makeReview(e.work, e.owner, await e.create({ title: "final dependency" }));
      const doneDependency = await e.work.complete(e.owner, finalDependencyReview.id, finalDependencyReview.version);
      const dependencyOwner = await e.create({ title: "cannot depend on final" });
      expect(await errorCode(e.work.addDependency(e.owner, dependencyOwner.id, doneDependency.id))).toBe("invalid_state");
    } finally {
      await e.close();
    }
  });

  test("WC-20/21/22/30/31/52: serialized claims, monotonic numbers, lapse, renew, claim_lost, and version conflicts", async () => {
    const e = await environment();
    try {
      let item = await e.create({ title: "claim flow" });
      item = await e.work.promote(e.owner, item.id, item.version, "person_promoted");
      const racing = await Promise.allSettled([
        e.work.claim(e.owner, item.id, { sessionId: "runner-a", expectedVersion: item.version }),
        e.work.claim(e.owner, item.id, { sessionId: "runner-b", expectedVersion: item.version }),
      ]);
      expect(racing.filter((result) => result.status === "fulfilled")).toHaveLength(1);
      const failure = racing.find((result) => result.status === "rejected");
      expect(failure?.status === "rejected" && failure.reason).toBeInstanceOf(OrchestraError);
      if (failure?.status === "rejected") expect((failure.reason as OrchestraError).code).toBe("already_claimed");
      const firstClaim = racing.find((result) => result.status === "fulfilled");
      if (firstClaim?.status !== "fulfilled") throw new Error("claim did not succeed");
      expect(firstClaim.value.claimNumber).toBe(1);
      const initialHolder = firstClaim.value.item.claimHolder!;
      e.advance(20 * 60_000);
      const renewed = await e.work.renew(e.owner, item.id, { sessionId: initialHolder, claimNumber: firstClaim.value.claimNumber });
      expect(renewed.claimUntil).toBe(new Date(START + 50 * 60_000).toISOString());
      e.advance(10 * 60_000);
      expect(await e.work.sweep()).toBe(0);
      e.advance(20 * 60_000);
      expect(await e.work.sweep()).toBe(1);
      const lapsed = await e.work.get(e.owner, e.projectId, item.id);
      expect(lapsed).toMatchObject({ state: "ready", claim: null, cause: "claim_lapsed" });
      expect(await errorCode(e.work.renew(e.owner, item.id, { sessionId: initialHolder, claimNumber: firstClaim.value.claimNumber }))).toBe("claim_lost");
      expect(await errorCode(e.work.submit(e.owner, item.id, { sessionId: initialHolder, claimNumber: firstClaim.value.claimNumber }))).toBe("claim_lost");
      item = await e.work.claim(e.owner, item.id, { sessionId: "runner-a", expectedVersion: lapsed.version }).then((claim) => claim.item);
      expect(item.claimNumber).toBe(2);
      const updated = await e.work.update(e.owner, item.id, { expectedVersion: item.version, title: "winner", description: "", priority: 1 });
      expect(await errorCode(e.work.update(e.owner, item.id, { expectedVersion: item.version, title: "stale", description: "", priority: 1 }))).toBe("version_conflict");
      expect(updated.title).toBe("winner");
      item = updated;
      item = await e.work.release(e.owner, item.id, { sessionId: "runner-a", claimNumber: 2 });
      const thirdClaim = await e.work.claim(e.owner, item.id, { sessionId: "runner-a", expectedVersion: item.version });
      expect(thirdClaim.claimNumber).toBe(3);
    } finally {
      await e.close();
    }
  });

  test("proposed work stays proposed; pickup and review timeouts do not move state", async () => {
    const e = await environment();
    try {
      const proposed = await e.create({ title: "manual promotion" });
      e.advance(10 * 60_000);
      expect(await e.work.sweep()).toBe(0);
      const stillProposed = await e.work.get(e.owner, e.projectId, proposed.id);
      expect(stillProposed).toMatchObject({ state: "proposed", cause: "created" });

      let entry = await e.work.promote(e.owner, proposed.id, stillProposed.version, "person_promoted");
      e.advance(24 * 60 * 60_000);
      expect(await e.work.sweep()).toBe(1);
      expect(await e.work.sweep()).toBe(0);
      entry = await e.work.get(e.owner, e.projectId, entry.id);
      expect(entry.state).toBe("ready");

      let review = await e.create({ title: "review deadline" });
      review = await makeReview(e.work, e.owner, review);
      e.advance(24 * 60 * 60_000);
      expect(await e.work.sweep()).toBe(1);
      expect((await e.work.get(e.owner, e.projectId, review.id)).state).toBe("in_review");
      const cards = await e.work.needsYou(e.owner);
      expect(cards).toEqual(expect.arrayContaining([
        expect.objectContaining({ kind: "timed_out", itemId: entry.id, reason: "pickup" }),
        expect.objectContaining({ kind: "timed_out", itemId: review.id, reason: "review" }),
      ]));
    } finally {
      await e.close();
    }
  });

  test("WC-65/66/67/70: every return reason, default count, park, and manual reset", async () => {
    const e = await environment();
    try {
      for (const reason of ["review_failed", "denied", "gate_expired"]) {
        const inReview = await makeReview(e.work, e.owner, await e.create({ title: `return ${reason}` }));
        const returned = await e.work.returnItem(e.owner, inReview.id, { expectedVersion: inReview.version, reason });
        expect(returned).toMatchObject({ state: "ready", returns: 1, cause: reason });
      }

      let item = await e.create({ title: "default return limit" });
      item = await e.work.promote(e.owner, item.id, item.version, "person_promoted");
      for (let returnNumber = 1; returnNumber <= 3; returnNumber++) {
        const claim = await e.work.claim(e.owner, item.id, { sessionId: "runner", expectedVersion: item.version });
        expect(claim.claimNumber).toBe(returnNumber);
        expect(claim.item.returns).toBe(returnNumber - 1);
        item = await e.work.submit(e.owner, item.id, { sessionId: "runner", claimNumber: claim.claimNumber });
        expect(item.returns).toBe(returnNumber - 1);
        item = await e.work.returnItem(e.owner, item.id, { expectedVersion: item.version, reason: "review_failed" });
        expect(item.returns).toBe(returnNumber);
        expect(item.state).toBe(returnNumber < 3 ? "ready" : "proposed");
      }
      expect(item).toMatchObject({ parkedReason: "return_limit", cause: "return_limit", returns: 3 });
      expect((await e.work.next(e.owner, e.projectId, 100)).some((candidate) => candidate.id === item.id)).toBe(false);
      item = await e.work.promote(e.owner, item.id, item.version, "person_promoted");
      expect(item).toMatchObject({ state: "ready", returns: 0, parkedReason: null });
    } finally {
      await e.close();
    }
  });

  test("WC-50: client item ids make create retries idempotent", async () => {
    const e = await environment();
    try {
      const input = { title: "one item", description: "retry", priority: 3, clientItemId: "retry-key", dependencies: [] };
      const first = await e.work.create(e.owner, e.projectId, input);
      const repeated = await e.work.create(e.owner, e.projectId, input);
      expect(repeated).toEqual(first);
      expect((await e.work.list(e.owner, e.projectId)).filter((item) => item.clientItemId === "retry-key")).toHaveLength(1);
      expect((await e.store.auditOf(e.projectId)).filter((row) => row.action === "work_item.created" && row.target === first.id)).toHaveLength(1);
    } finally {
      await e.close();
    }
  });
});

describe("work routes and needs-you", () => {
  test("members read and write, viewers read only, and nonmembers get 404", async () => {
    let clock = START;
    const db = openTestDb();
    await migrate(db);
    const store = new OrchestraStore(db, { now: () => new Date(clock) });
    const work = new WorkStore(db, { now: () => new Date(clock) });
    const handle = createApp({ store, work, auth: new DevAuth(), webConfig: { mode: "dev" } });
    const call = async (method: string, path: string, who: string, body?: unknown) => {
      const response = await handle(new Request(`http://localhost${path}`, {
        method,
        headers: { authorization: `Bearer dev:${who}`, ...(body === undefined ? {} : { "content-type": "application/json" }) },
        body: body === undefined ? undefined : JSON.stringify(body),
      }));
      const value: unknown = await response.json();
      return { status: response.status, body: value };
    };
    try {
      const created = await call("POST", "/v1/projects", "alice", { name: "Routes", clientProjectId: "routes" });
      const projectId = ProjectSchema.parse(created.body).id;
      await call("GET", "/v1/me", "bob");
      await call("PUT", `/v1/projects/${projectId}/members/bob`, "alice", { role: "viewer" });
      await call("GET", "/v1/me", "charlie");
      await call("PUT", `/v1/projects/${projectId}/members/charlie`, "alice", { role: "member" });
      const memberItem = WorkItemSchema.parse((await call("POST", `/v1/projects/${projectId}/work`, "charlie", {
        title: "member item", description: "", priority: 1, clientItemId: "member-item", dependencies: [],
      })).body);
      const promotedByPerson = await call("POST", `/v1/projects/${projectId}/work/${memberItem.id}/promote`, "charlie", { expectedVersion: memberItem.version });
      expect(promotedByPerson.status).toBe(200);
      // A promote by a person has the cause person_promoted, not lead_promoted.
      expect(WorkItemSchema.parse(promotedByPerson.body)).toMatchObject({ state: "ready", cause: "person_promoted" });
      const readyItem = WorkItemSchema.parse((await call("POST", `/v1/projects/${projectId}/work`, "charlie", {
        title: "ready item", description: "", priority: 0, clientItemId: "ready-item", dependencies: [], state: "ready",
      })).body);
      expect(readyItem).toMatchObject({ state: "ready", cause: "created", version: 1 });
      const promotedDetail = (await call("GET", `/v1/projects/${projectId}/work/${memberItem.id}`, "charlie")).body as { transitions: { to: string; cause: string; actor: string }[] };
      expect(promotedDetail.transitions.at(-1)).toMatchObject({ to: "ready", cause: "person_promoted", actor: "charlie" });
      const itemResponse = await call("POST", `/v1/projects/${projectId}/work`, "alice", {
        title: "route item", description: "", priority: 0, clientItemId: "route-item", dependencies: [],
      });
      const itemId = WorkItemSchema.parse(itemResponse.body).id;
      expect((await call("GET", `/v1/projects/${projectId}/work`, "bob")).status).toBe(200);
      expect((await call("GET", `/v1/projects/${projectId}/work/${itemId}`, "outsider")).status).toBe(404);
      expect((await call("POST", `/v1/projects/${projectId}/work`, "bob", {
        title: "denied", description: "", priority: 0, clientItemId: "denied", dependencies: [],
      })).status).toBe(403);
      expect((await call("PUT", `/v1/projects/${projectId}/settings/work-return-limit`, "bob", { workReturnLimit: 4 })).status).toBe(403);
      const limitResponse = await call("PUT", `/v1/projects/${projectId}/settings/work-return-limit`, "alice", { workReturnLimit: 4 });
      expect(WorkReturnLimitSchema.parse(limitResponse.body).workReturnLimit).toBe(4);
      expect((await call("GET", `/v1/projects/${projectId}/queue/next?count=0`, "alice")).status).toBe(400);
      const other = ProjectSchema.parse((await call("POST", "/v1/projects", "alice", { name: "Other", clientProjectId: "other" })).body).id;
      // An item id under the URL of another project is not found there, and the item does not change.
      expect((await call("POST", `/v1/projects/${other}/work/${itemId}/cancel`, "alice", { expectedVersion: 1, reason: "wrong project" })).status).toBe(404);
      expect((await call("GET", `/v1/projects/${other}/work/${itemId}`, "alice")).status).toBe(404);
      expect(WorkItemSchema.parse((await call("GET", `/v1/projects/${projectId}/work/${itemId}`, "alice")).body).state).toBe("proposed");
    } finally {
      await db.close();
    }
  });

  test("needs-you includes parked and timed-out work for project members only", async () => {
    let clock = START;
    const db = openTestDb();
    await migrate(db);
    const store = new OrchestraStore(db, { now: () => new Date(clock) });
    const work = new WorkStore(db, { now: () => new Date(clock) });
    const handle = createApp({ store, work, auth: new DevAuth(), webConfig: { mode: "dev" } });
    const call = async (who: string) => {
      const response = await handle(new Request("http://localhost/v1/needs-you", { headers: { authorization: `Bearer dev:${who}` } }));
      const body = NeedsYouList.parse(await response.json());
      return { status: response.status, body };
    };
    try {
      await store.touchUser({ id: "alice", tenant: "dev", login: "alice@dev.local" });
      const { project } = await store.createProject({ id: "alice", tenant: "dev", login: "alice@dev.local" }, { name: "Needs you", clientProjectId: "needs-you" });
      await work.setReturnLimit({ id: "alice", tenant: "dev", login: "alice@dev.local" }, project.id, 1);
      const parked = await work.create({ id: "alice", tenant: "dev", login: "alice@dev.local" }, project.id, {
        title: "parked", description: "", priority: 0, clientItemId: "parked", dependencies: [],
      });
      let parkedItem = await work.promote({ id: "alice", tenant: "dev", login: "alice@dev.local" }, parked.id, parked.version, "person_promoted");
      const parkedClaim = await work.claim({ id: "alice", tenant: "dev", login: "alice@dev.local" }, parked.id, { sessionId: "runner", expectedVersion: parkedItem.version });
      parkedItem = await work.submit({ id: "alice", tenant: "dev", login: "alice@dev.local" }, parked.id, { sessionId: "runner", claimNumber: parkedClaim.claimNumber });
      parkedItem = await work.returnItem({ id: "alice", tenant: "dev", login: "alice@dev.local" }, parked.id, { expectedVersion: parkedItem.version, reason: "review_failed" });
      expect(parkedItem.parkedReason).toBe("return_limit");

      const pickup = await work.create({ id: "alice", tenant: "dev", login: "alice@dev.local" }, project.id, {
        title: "pickup timed out", description: "", priority: 0, clientItemId: "pickup", dependencies: [],
      });
      await work.promote({ id: "alice", tenant: "dev", login: "alice@dev.local" }, pickup.id, pickup.version, "person_promoted");
      const review = await work.create({ id: "alice", tenant: "dev", login: "alice@dev.local" }, project.id, {
        title: "review timed out", description: "", priority: 0, clientItemId: "review", dependencies: [],
      });
      const inReview = await makeReview(work, { id: "alice", tenant: "dev", login: "alice@dev.local" }, review);
      clock += 24 * 60 * 60_000;
      await work.sweep(new Date(clock));
      const ownerCards = await call("alice");
      expect(ownerCards.status).toBe(200);
      expect(ownerCards.body.items).toEqual(expect.arrayContaining([
        expect.objectContaining({ kind: "return_limit", itemId: parked.id, reason: "return_limit" }),
        expect.objectContaining({ kind: "timed_out", itemId: pickup.id, reason: "pickup" }),
        expect.objectContaining({ kind: "timed_out", itemId: inReview.id, reason: "review" }),
      ]));
      expect((await call("outsider")).body.items).toEqual([]);
    } finally {
      await db.close();
    }
  });
});
