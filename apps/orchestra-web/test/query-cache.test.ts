// The data layer without a browser: query keys, the transcript merge, the live stream into the cache, the
// persistence filter, and one optimistic mutation with its rollback. Deterministic: no timers, no network.
import { expect, test } from "bun:test";
import { dehydrate, MutationObserver, QueryClient } from "@tanstack/react-query";
import type { LeadTranscript, LeadTranscriptItem, WorkItem } from "@orchestra/orchestra-contract";
import type { SessionSnapshot, SessionSummary, StreamEvent } from "@orchestra/client-core/types.ts";
import { personFromJwt } from "../src/api.ts";
import { applySessionEvent, hasSecret, mergeTranscript, mergeTranscriptItems, readTranscript, shouldPersistQuery } from "../src/cache.ts";
import { cacheStreamEvent, workActionMutation } from "../src/queries.ts";
import { cacheBuster, keys, PERSISTED_RESOURCES, persistKey } from "../src/query-keys.ts";

const item = (seq: number, text = `message ${seq}`): LeadTranscriptItem => ({ seq, id: `item-${seq}`, kind: "assistant", text });
const page = (items: LeadTranscriptItem[], nextAfter: number, hasMore = false): LeadTranscript => ({ items, nextAfter, hasMore });

test("each resource key starts with its resource, and a resource key covers its parts", () => {
  expect(keys.me()).toEqual(["me"]);
  expect(keys.projects()).toEqual(["projects", "active"]);
  expect(keys.projects("archived")).toEqual(["projects", "archived"]);
  expect(keys.project("p1")).toEqual(["project", "p1", "detail"]);
  expect(keys.members("p1").slice(0, 2)).toEqual([...keys.projectAll("p1")]);
  expect(keys.threads("p1")).toEqual(["threads", "p1"]);
  expect(keys.thread("t1").slice(0, 2)).toEqual([...keys.threadAll("t1")]);
  expect(keys.threadTranscript("t1").slice(0, 2)).toEqual([...keys.threadAll("t1")]);
  expect(keys.workBoard("p1").slice(0, 2)).toEqual([...keys.workAll("p1")]);
  expect(keys.workComments("p1", "w1").slice(0, 4)).toEqual([...keys.workItemAll("p1", "w1")]);
  expect(keys.workItemAll("p1", "w1").slice(0, 2)).toEqual([...keys.workAll("p1")]);
  expect(keys.sessions("p1")[0]).toBe(keys.allSessions()[0]);
  expect(keys.leadSettings("p1").slice(0, 2)).toEqual([...keys.settingsAll("p1")]);
  expect(keys.needsYou()).toEqual(["needs-you"]);
  // The Sand sign-in state is not kept on disk; every other resource is.
  expect(PERSISTED_RESOURCES.has(keys.sandStatus()[0])).toBe(false);
  expect(PERSISTED_RESOURCES.has(keys.memory("p1")[0])).toBe(true);
  expect(persistKey("dev:alex")).toBe("orchestra.query.dev:alex");
  expect(cacheBuster("1.2.3", "dev:alex")).toBe("1.2.3:dev:alex");
  expect(cacheBuster("1.2.4", "dev:alex")).not.toBe(cacheBuster("1.2.3", "dev:alex"));
});

test("a transcript page merges by ID in seq order, and the cursor never goes back", () => {
  const first = mergeTranscript(undefined, page([item(1), item(2)], 2));
  expect(first.items.map((entry) => entry.id)).toEqual(["item-1", "item-2"]);
  expect(first.cursor).toBe(2);
  // A repeat of item 2 (changed) and a new item 3, out of order.
  const second = mergeTranscript(first, page([item(3), item(2, "edited")], 3));
  expect(second.items.map((entry) => entry.seq)).toEqual([1, 2, 3]);
  expect(second.items[1]).toMatchObject({ text: "edited" });
  expect(second.cursor).toBe(3);
  // An empty page with an older `nextAfter` keeps the cursor and the same items array.
  const third = mergeTranscript(second, page([], 1));
  expect(third.cursor).toBe(3);
  expect(third.items).toBe(second.items);
  expect(mergeTranscriptItems(second.items, [])).toBe(second.items);
});

test("a cached transcript reads only after its cursor, and pages until the server has no more", async () => {
  const asked: number[] = [];
  const server = [item(1), item(2), item(3), item(4), item(5)];
  const read = async (after: number) => {
    asked.push(after);
    const rest = server.filter((entry) => entry.seq > after).slice(0, 2);
    const last = rest.at(-1)?.seq ?? after;
    return page(rest, last, server.some((entry) => entry.seq > last));
  };
  const full = await readTranscript(undefined, read);
  expect(asked).toEqual([0, 2, 4]);
  expect(full.items.map((entry) => entry.seq)).toEqual([1, 2, 3, 4, 5]);
  asked.length = 0;
  const again = await readTranscript(full, read);
  expect(asked).toEqual([5]);
  expect(again.items).toBe(full.items);
});

function snapshot(): SessionSnapshot {
  return {
    session: { id: "s1", status: "running", attention: "none" } as SessionSummary,
    items: [],
    requests: [],
    queue: [],
    usage: {} as SessionSnapshot["usage"],
    failure: null,
    lastSeq: 10,
  };
}

test("a stream event changes the cached session once; a repeat, a draft and a resync change nothing", () => {
  const start = snapshot();
  const upsert = { seq: 11, type: "item.upsert", item: { id: "i1" } } as unknown as StreamEvent;
  const next = applySessionEvent(start, upsert);
  expect(next.lastSeq).toBe(11);
  expect(next.items).toHaveLength(1);
  expect(applySessionEvent(next, upsert)).toBe(next);
  expect(applySessionEvent(next, { type: "draft", itemId: "i1", kind: "assistant_message", text: "hi" })).toBe(next);
  expect(applySessionEvent(next, { type: "resync" })).toBe(next);
  const opened = applySessionEvent(next, { seq: 12, type: "request.opened", request: { id: "r1" } } as unknown as StreamEvent);
  expect(opened.requests).toHaveLength(1);
  // The request card goes only when the server closes the request.
  expect(applySessionEvent(opened, { seq: 13, type: "request.closed", requestId: "r1", outcome: "answered" }).requests).toHaveLength(0);
});

test("the live stream writes into the session and into every list that has the session", () => {
  const qc = new QueryClient();
  qc.setQueryData(keys.session("s1"), snapshot());
  const listed = [{ id: "s1", status: "running", attention: "none" }, { id: "s2", status: "idle", attention: "none" }] as SessionSummary[];
  qc.setQueryData(keys.sessions("p1"), listed);
  qc.setQueryData(keys.sessions("p2"), [listed[1]]);
  const other = qc.getQueryData(keys.sessions("p2"));

  cacheStreamEvent(qc, "s1", { seq: 11, type: "item.upsert", item: { id: "i1" } } as unknown as StreamEvent);
  expect(qc.getQueryData<SessionSnapshot>(keys.session("s1"))?.lastSeq).toBe(11);

  cacheStreamEvent(qc, "s1", { type: "status", status: "idle", attention: "input" });
  expect(qc.getQueryData<SessionSnapshot>(keys.session("s1"))?.session).toMatchObject({ status: "idle", attention: "input" });
  expect(qc.getQueryData<SessionSummary[]>(keys.sessions("p1"))?.[0]).toMatchObject({ status: "idle", attention: "input" });
  expect(qc.getQueryData<SessionSummary[]>(keys.sessions("p1"))?.[1]).toBe(listed[1]);
  // A list without the session is not changed.
  expect(qc.getQueryData(keys.sessions("p2"))).toBe(other);
});

const jwt = (claims: object) => `eyJhbGciOiJub25lIn0.${btoa(JSON.stringify(claims)).replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_")}.`;

test("only successful answers of known resources without secrets are kept on disk", () => {
  const ok = (queryKey: unknown[], data: unknown) => shouldPersistQuery({ queryKey, state: { status: "success", data } });
  expect(ok(["projects", "active"], [{ id: "p1", name: "One" }])).toBe(true);
  expect(shouldPersistQuery({ queryKey: ["projects", "active"], state: { status: "error", data: undefined } })).toBe(false);
  expect(shouldPersistQuery({ queryKey: ["projects", "active"], state: { status: "pending", data: undefined } })).toBe(false);
  expect(ok(["sand-status"], true)).toBe(false);
  expect(ok(["unknown"], {})).toBe(false);
  expect(ok(["me"], { id: "u1", accessToken: "x" })).toBe(false);
  expect(ok(["me"], { nested: [{ client_secret: "x" }] })).toBe(false);
  expect(ok(["memory", "p1"], { items: [{ text: jwt({ sub: "a" }) }] })).toBe(false);
  expect(ok(["memory", "p1"], { items: [{ text: "Bearer abc" }] })).toBe(false);
  // An empty secret field (a form default) is not a secret.
  expect(ok(["settings", "p1", "dispatch"], { token: "" })).toBe(true);
  expect(hasSecret({ text: "a JWT is three parts: eyJ..." })).toBe(false);

  const qc = new QueryClient();
  qc.setQueryData(keys.projects(), [{ id: "p1" }]);
  qc.setQueryData(keys.sandStatus(), true);
  qc.setQueryData(keys.me(), { id: "u1", password: "x" });
  const kept = dehydrate(qc, { shouldDehydrateQuery: shouldPersistQuery, shouldDehydrateMutation: () => false });
  expect(kept.queries.map((query) => query.queryKey)).toEqual([["projects", "active"]]);
  expect(kept.mutations).toEqual([]);
});

test("the cache belongs to the person in the token, read without a request", () => {
  expect(personFromJwt(jwt({ oid: "o-1", sub: "s-1" }))).toBe("entra:o-1");
  expect(personFromJwt(jwt({ sub: "s-1" }))).toBe("entra:s-1");
  expect(personFromJwt(jwt({}))).toBeNull();
  expect(personFromJwt("not-a-jwt")).toBeNull();
});

const work = (id: string, state: WorkItem["state"]): WorkItem => ({
  id, projectId: "p1", title: id, description: "", state, priority: 0, createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z", version: 1, claimHolder: null, claimNumber: 0, claimUntil: null, returns: 0,
  parkedReason: null, cause: "", clientItemId: id, dependencyCount: 0,
});

test("promote moves the card at once, and back when the server refuses", async () => {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const board = [work("w1", "proposed"), work("w2", "ready")];
  qc.setQueryData(keys.workBoard("p1"), board);
  let answer!: { resolve: (item: WorkItem) => void; reject: (error: Error) => void };
  const reply = () => new Promise<WorkItem>((resolve, reject) => { answer = { resolve, reject }; });
  const api = { promoteWorkItem: reply, completeWorkItem: reply, returnWorkItem: reply, cancelWorkItem: reply, reviewSessionWork: reply };

  const refused = new MutationObserver(qc, workActionMutation(qc, api, "p1")).mutate({ action: "promote", item: { id: "w1", version: 1 } });
  // onMutate runs before the request: wait until the answer is pending.
  while (!answer) await Promise.resolve();
  expect(qc.getQueryData<WorkItem[]>(keys.workBoard("p1"))?.[0]?.state).toBe("ready");
  answer.reject(new Error("version conflict"));
  await expect(refused).rejects.toThrow("version conflict");
  expect(qc.getQueryData<WorkItem[]>(keys.workBoard("p1"))).toEqual(board);

  answer = undefined as never;
  const accepted = new MutationObserver(qc, workActionMutation(qc, api, "p1")).mutate({ action: "promote", item: { id: "w1", version: 1 } });
  while (!answer) await Promise.resolve();
  answer.resolve({ ...work("w1", "ready"), version: 2 });
  await accepted;
  expect(qc.getQueryData<WorkItem[]>(keys.workBoard("p1"))?.[0]).toMatchObject({ state: "ready", version: 2 });
});
