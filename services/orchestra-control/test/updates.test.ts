import { expect, test } from "bun:test";
import { InboxUpdateList } from "@orchestra/orchestra-contract";
import { DevAuth } from "../src/auth.ts";
import { createApp } from "../src/app.ts";
import { migrate } from "../src/schema.ts";
import { OrchestraStore, type Caller } from "../src/store.ts";
import { WorkStore } from "../src/work.ts";
import { openTestDb } from "./test-db.ts";

const START = Date.parse("2026-12-01T10:00:00.000Z");
const HOUR = 60 * 60 * 1000;

test("GET /v1/updates lists done work, the person's runs and the children of the person's threads, newest first", async () => {
  let clock = START;
  const now = () => new Date(clock);
  const db = openTestDb();
  await migrate(db);
  const store = new OrchestraStore(db, { now });
  const work = new WorkStore(db, { now });
  const handle = createApp({ store, work, auth: new DevAuth(), webConfig: { mode: "dev" }, now });
  const call = async (who: string, query = "") => {
    const response = await handle(new Request(`http://localhost/v1/updates${query}`, { headers: { authorization: `Bearer dev:${who}` } }));
    return { status: response.status, body: response.status === 200 ? InboxUpdateList.parse(await response.json()) : null };
  };
  const alice: Caller = { id: "alice", tenant: "dev", login: "alice@dev.local" };
  const bob: Caller = { id: "bob", tenant: "dev", login: "bob@dev.local" };
  const iso = (time: number) => new Date(time).toISOString();
  try {
    await store.touchUser(alice);
    await store.touchUser(bob);
    await store.touchUser({ id: "carol", tenant: "dev", login: "carol@dev.local" });
    const { project } = await store.createProject(alice, { name: "Updates", clientProjectId: "updates" });
    await store.setMember(alice, project.id, "bob", "member");

    // A work item done 3 hours after the start.
    let item = await work.create(alice, project.id, { title: "Ship it", description: "", priority: 0, clientItemId: "ship", dependencies: [] });
    item = await work.promote(alice, item.id, item.version, "person_promoted");
    const claim = await work.claim(alice, item.id, { sessionId: "runner", expectedVersion: item.version });
    item = await work.submit(alice, item.id, { sessionId: "runner", claimNumber: claim.claimNumber });
    clock = START + 3 * HOUR;
    item = await work.complete(alice, item.id, item.version);

    await db.run(
      `INSERT INTO person_work_comments (id, project_id, item_id, user_id, client_comment_id, text, created_at)
       VALUES ('comment-bob', ?, ?, 'alice', 'comment-client-1', 'A person comment.', ?)`, project.id, item.id, iso(START + 2 * HOUR),
    );
    // Alice's run: submitted at +1 h (with a pull request of its session), a failed try at +2 h.
    await db.run(
      `INSERT INTO dispatches (id, project_id, item_id, state, result, tries, requested_by, start_limit_ms, created_at, updated_at, version)
       VALUES ('dispatch-1', ?, ?, 'settled', 'submitted', 2, 'alice', 120000, ?, ?, 3)`, project.id, item.id, iso(START), iso(START + 2 * HOUR),
    );
    await db.run(`INSERT INTO dispatch_runs (dispatch_id, try_number, session_id, started_at, ended_at, end_code) VALUES ('dispatch-1', 1, 'session-1', ?, ?, 'done')`, iso(START), iso(START + HOUR));
    await db.run(`INSERT INTO dispatch_transitions (id, dispatch_id, "from", "to", cause, actor, at) VALUES ('t-1', 'dispatch-1', 'active', 'settled', 'submitted', 'system', ?)`, iso(START + HOUR));
    await db.run(`INSERT INTO dispatch_transitions (id, dispatch_id, "from", "to", cause, actor, at) VALUES ('t-2', 'dispatch-1', 'active', 'retry_wait', 'harness_error', 'system', ?)`, iso(START + 2 * HOUR));
    await db.run(`INSERT INTO dispatch_transitions (id, dispatch_id, "from", "to", cause, actor, at) VALUES ('t-3', 'dispatch-1', 'requested', 'active', 'session_claimed', 'system', ?)`, iso(START + 2 * HOUR));
    await db.run(
      `INSERT INTO session_pull_requests (session_id, repository, number, host, url, head, base, draft, ref_kind, ref_id, opened_at, updated_at)
       VALUES ('session-1', 'acme/app', 7, 'github.com', 'https://github.com/acme/app/pull/7', 'orchestra/x/1', 'main', 1, 'dispatch', 'dispatch-1', ?, ?)`,
      iso(START), iso(START),
    );
    // An old transition, out of the 14-day window.
    await db.run(`INSERT INTO dispatch_transitions (id, dispatch_id, "from", "to", cause, actor, at) VALUES ('t-old', 'dispatch-1', 'active', 'settled', 'submitted', 'system', ?)`, iso(START - 20 * 24 * HOUR));

    // Alice's lead thread with a child that ended at +4 h and one that failed at +5 h.
    await db.run(
      `INSERT INTO leads (id, project_id, owner_kind, owner_user_id, model, auto_start, max_live_per_thread, max_live, daily_limit, version, created_at, updated_at)
       VALUES ('lead-1', ?, 'person', 'alice', NULL, 1, 2, 4, 20, 1, ?, ?)`, project.id, iso(START), iso(START),
    );
    await db.run(
      `INSERT INTO lead_threads (id, lead_id, project_id, client_thread_id, title, session_id, sandbox_name, work_item_id, state, model, initial_prompt, created_at, last_activity_at)
       VALUES ('thread-1', 'lead-1', ?, 'c-1', 'Plan the release', 'lead-session', NULL, ?, 'open', NULL, 'plan', ?, ?)`, project.id, item.id, iso(START), iso(START),
    );
    await db.run(
      `INSERT INTO lead_delegations (id, thread_id, title, work_item_id, prompt, model, report_mode, state, child_session_id, result_state, result_summary, created_at, ended_at)
       VALUES ('child-1', 'thread-1', 'Write the notes', ?, 'notes', NULL, 'reply', 'ended', 'child-session-1', 'prompt.done', '  The notes are in the PR.  ', ?, ?)`,
      item.id, iso(START), iso(START + 4 * HOUR),
    );
    await db.run(
      `INSERT INTO lead_delegations (id, thread_id, title, work_item_id, prompt, model, report_mode, state, child_session_id, result_state, result_summary, created_at, ended_at)
       VALUES ('child-2', 'thread-1', 'Run the checks', ?, 'checks', NULL, 'reply', 'failed', NULL, 'turn_limit', NULL, ?, ?)`,
      item.id, iso(START), iso(START + 5 * HOUR),
    );
    await db.run(
      `INSERT INTO lead_delegations (id, thread_id, title, work_item_id, prompt, model, report_mode, state, child_session_id, result_state, result_summary, created_at, ended_at)
       VALUES ('child-3', 'thread-1', 'Still running', ?, 'run', NULL, 'reply', 'running', NULL, NULL, NULL, ?, NULL)`,
      item.id, iso(START),
    );

    clock = START + 6 * HOUR;
    const mine = await call("alice");
    expect(mine.status).toBe(200);
    expect(mine.body!.items.map((update) => update.id)).toEqual([
      "child_failed:child-2", "child_done:child-1", expect.stringMatching(/^work_done:/), "run_failed:t-2", "run_done:t-1",
    ]);
    const [childFailed, childDone, workDone, runFailed, runDone] = mine.body!.items;
    expect(childFailed).toMatchObject({ kind: "child_failed", threadId: "thread-1", delegationId: "child-2", result: "turn_limit", summary: null, title: "Run the checks" });
    expect(childDone).toMatchObject({ kind: "child_done", threadId: "thread-1", sessionId: "child-session-1", summary: "The notes are in the PR.", result: null });
    expect(workDone).toMatchObject({ kind: "work_done", projectId: project.id, itemId: item.id, title: "Ship it", result: "completed", threadId: null });
    expect(runFailed).toMatchObject({ kind: "run_failed", result: "harness_error", sessionId: "session-1" });
    expect(runDone).toMatchObject({ kind: "run_done", result: null, sessionId: "session-1", itemId: item.id });
    expect(runDone!.pullRequests.map((pr) => pr.url)).toEqual(["https://github.com/acme/app/pull/7"]);

    // The limit keeps the newest.
    expect((await call("alice", "?limit=2")).body!.items.map((update) => update.kind)).toEqual(["child_failed", "child_done"]);
    expect((await call("alice", "?limit=0")).status).toBe(400);
    // Bob is a member: he sees the work transition and Alice's comment, not Alice's runs or private threads.
    const bobUpdates = (await call("bob")).body!.items;
    expect(bobUpdates.map((update) => update.kind)).toEqual(["work_done", "work_comment"]);
    expect(bobUpdates[1]).toMatchObject({ id: "work_comment:comment-bob", title: "Ship it", summary: "A person comment." });
    // Carol is not a member: nothing.
    expect((await call("carol")).body!.items).toEqual([]);
    // Fifteen days later, the window is empty.
    clock = START + 15 * 24 * HOUR;
    expect((await call("alice")).body!.items).toEqual([]);
  } finally {
    await db.close();
  }
});
