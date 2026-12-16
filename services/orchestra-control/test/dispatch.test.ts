import { describe, expect, test } from "bun:test";
import type { CreateSandSessionInput, RepositoryCheck, SandApi, SandPromptState, SandSessionState, SandTranscriptItem, ServiceEvent } from "../src/sand.ts";
import { HttpSandApi, safePullRequestUrl, SandApiError, workerPolicy } from "../src/sand.ts";
import { openTestDb } from "./test-db.ts";
import { migrate } from "../src/schema.ts";
import { DispatchStore } from "../src/dispatch.ts";
import { createApp } from "../src/app.ts";
import { OrchestraError, type Caller, OrchestraStore } from "../src/store.ts";
import { WorkStore } from "../src/work.ts";
import { Dispatch, type DispatchSettingsBody } from "@orchestra/orchestra-contract";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const START = Date.parse("2026-11-28T12:00:00.000Z");

type Outcome = { prompt: SandPromptState; session: SandSessionState };

class FakeSandApi implements SandApi {
  readonly createCalls: CreateSandSessionInput[] = [];
  readonly stopCalls: { personId: string; sessionId: string; clientRequestId: string }[] = [];
  readonly outcomes = new Map<string, Outcome>();
  readonly sessionItemsById = new Map<string, SandTranscriptItem[]>();
  readonly sendCalls: { personId: string; sessionId: string; clientRequestId: string; content: string; promptId: string }[] = [];
  private readonly sentPrompts = new Map<string, string>();
  private readonly requestSessions = new Map<string, { sessionId: string; promptId: string }>();
  nextCreateError: unknown = null;
  nextWaitError: unknown = null;
  beforeCreate: ((input: CreateSandSessionInput) => Promise<void>) | null = null;
  afterCreate: ((input: CreateSandSessionInput, made: { sessionId: string; promptId: string }) => Promise<void>) | null = null;
  readonly feedEvents: ServiceEvent[] = [];
  readonly eventCalls: { after: number; label: string; wait: number }[] = [];
  nextEventsError: unknown = null;

  async createSession(input: CreateSandSessionInput): Promise<{ sessionId: string; promptId: string }> {
    this.createCalls.push(structuredClone(input));
    if (this.beforeCreate) await this.beforeCreate(input);
    if (this.nextCreateError !== null) {
      const error = this.nextCreateError;
      this.nextCreateError = null;
      throw error;
    }
    const existing = this.requestSessions.get(input.clientRequestId);
    if (existing) return existing;
    const number = this.requestSessions.size + 1;
    const made = { sessionId: `sand_${number}`, promptId: `prompt_${number}` };
    this.requestSessions.set(input.clientRequestId, made);
    this.outcomes.set(made.sessionId, {
      prompt: { status: "running", sessionStatus: "running", error: null },
      session: { status: "running" },
    });
    if (this.afterCreate) await this.afterCreate(input, made);
    return made;
  }

  async getSessionState(_personId: string, sessionId: string): Promise<SandSessionState> {
    const outcome = this.outcomes.get(sessionId);
    if (!outcome) throw new Error("unknown fake session");
    return structuredClone(outcome.session);
  }

  async waitPrompt(_personId: string, sessionId: string, _promptId: string): Promise<SandPromptState> {
    if (this.nextWaitError !== null) {
      const error = this.nextWaitError;
      this.nextWaitError = null;
      throw error;
    }
    const outcome = this.outcomes.get(sessionId);
    if (!outcome) throw new Error("unknown fake session");
    return structuredClone(outcome.prompt);
  }

  async stopSession(personId: string, sessionId: string, clientRequestId: string): Promise<void> {
    this.stopCalls.push({ personId, sessionId, clientRequestId });
    const outcome = this.outcomes.get(sessionId);
    if (outcome) {
      outcome.prompt = { status: "interrupted", sessionStatus: "archived", error: null };
      outcome.session = { status: "archived" };
    }
  }
  async sessionItems(_personId: string, sessionId: string): Promise<SandTranscriptItem[]> {
    return structuredClone(this.sessionItemsById.get(sessionId) ?? []);
  }

  async sendPrompt(personId: string, sessionId: string, clientRequestId: string, content: string): Promise<string> {
    const previous = this.sentPrompts.get(clientRequestId);
    if (previous) return previous;
    const promptId = `followup_${this.sentPrompts.size + 1}`;
    this.sentPrompts.set(clientRequestId, promptId);
    this.sendCalls.push({ personId, sessionId, clientRequestId, content, promptId });
    return promptId;
  }
  async checkRepo(_personId: string, repo: string): Promise<RepositoryCheck> {
    return { repo, host: null, login: "missing", reachable: false, defaultBranch: null };
  }
  async events(after: number, label: string, wait: number) {
    this.eventCalls.push({ after, label, wait });
    if (this.nextEventsError !== null) {
      const error = this.nextEventsError;
      this.nextEventsError = null;
      throw error;
    }
    const dispatchId = label.startsWith("orchestra.dispatch=") ? label.slice("orchestra.dispatch=".length) : null;
    const events = this.feedEvents.filter((event) => event.cursor > after && (dispatchId === null || event.labels["orchestra.dispatch"] === dispatchId))
      .sort((a, b) => a.cursor - b.cursor);
    return { events: structuredClone(events), cursor: events.at(-1)?.cursor ?? after, more: false };
  }

  setOutcome(sessionId: string, status: SandPromptState["status"], error: string | null = null): void {
    const sessionStatus = status === "done" ? "archived" : status === "failed" ? "failed" : status === "running" ? "running" : "archived";
    this.outcomes.set(sessionId, {
      prompt: { status, sessionStatus, error },
      session: { status: sessionStatus },
    });
  }
}

async function environment() {
  let clock = START;
  const now = () => new Date(clock);
  const db = openTestDb();
  await migrate(db);
  const store = new OrchestraStore(db, { now });
  const work = new WorkStore(db, { now });
  const owner: Caller = { id: "alice", tenant: "test", login: "alice@test.local" };
  const { project } = await store.createProject(owner, { name: "Dispatch", clientProjectId: crypto.randomUUID() });
  const sand = new FakeSandApi();
  const makeDispatch = () => new DispatchStore(store, work, sand, { backend: "azure", harness: "omp", now });
  const dispatch = makeDispatch();
  const readyItem = async (title: string) => {
    const item = await work.create(owner, project.id, {
      title,
      description: `Task details for ${title}`,
      priority: 0,
      clientItemId: crypto.randomUUID(),
      dependencies: [],
    });
    return work.promote(owner, item.id, item.version, "person_promoted");
  };
  const settings = (overrides: Partial<Omit<DispatchSettingsBody, "expectedVersion">> = {}, expectedVersion = 0): DispatchSettingsBody => ({
    pickup: "manual",
    cap: 2,
    retryLimit: 1,
    backoffStartMs: 120_000,
    startLimitMs: 120_000,
    expectedVersion,
    ...overrides,
  });
  return {
    db,
    store,
    work,
    owner,
    project,
    sand,
    dispatch,
    makeDispatch,
    readyItem,
    settings,
    now,
    advance: (milliseconds: number) => { clock += milliseconds; },
  };
}

async function errorCode(promise: Promise<unknown>): Promise<string | null> {
  try {
    await promise;
    return null;
  } catch (error) {
    return error instanceof OrchestraError ? error.code : error instanceof Error ? error.message : String(error);
  }
}

function dispatchEvent(
  dispatch: { id: string; sessionId: string | null; promptId: string | null },
  cursor: number,
  type: ServiceEvent["type"],
  errorCode?: string,
): ServiceEvent {
  return {
    cursor,
    sessionId: dispatch.sessionId!,
    type,
    labels: { "orchestra.dispatch": dispatch.id },
    at: new Date(START + cursor).toISOString(),
    ...(dispatch.promptId === null ? {} : { promptId: dispatch.promptId }),
    ...(errorCode === undefined ? {} : { errorCode }),
  };
}

function emitDispatchEvent(
  sand: FakeSandApi,
  dispatch: { id: string; sessionId: string | null; promptId: string | null },
  type: ServiceEvent["type"],
  errorCode?: string,
): void {
  const cursor = (sand.feedEvents.at(-1)?.cursor ?? 0) + 1;
  sand.feedEvents.push(dispatchEvent(dispatch, cursor, type, errorCode));
}

describe("dispatch on Sand (SQLite)", () => {
  test("worker policy allows only draft pull requests", () => {
    expect(workerPolicy("item-1", [{ repo: "acme/api" }]).pullRequest).toBe("draft");
  });

  test("project repositories reach Sand sessions in project order", async () => {
    const e = await environment();
    await e.store.addProjectRepo(e.owner, e.project.id, { repo: "https://github.com/acme/first.git", baseBranch: "trunk" });
    await e.store.addProjectRepo(e.owner, e.project.id, { repo: "https://dev.azure.com/acme/Platform/_git/api" });
    const item = await e.readyItem("Work with project repositories");

    await e.dispatch.start(e.owner, e.project.id, item.id);

    expect(e.sand.createCalls[0]?.repos).toEqual([
      { repo: "acme/first", baseBranch: "trunk" },
      { repo: "dev.azure.com/acme/Platform/api" },
    ]);
    // S7: the policy names the same repositories and lets the session push only under its own prefix.
    expect(e.sand.createCalls[0]?.policy).toEqual({
      git: "push-branch", branchPrefix: `orchestra/${item.id}/`, pullRequest: "draft",
      repositories: ["acme/first", "dev.azure.com/acme/Platform/api"],
    });
    expect(e.sand.createCalls[0]?.prompt).toContain(`push only to branches that start with "orchestra/${item.id}/"`);
    expect(e.sand.createCalls[0]?.prompt).toContain("You can open only a draft pull request (`draft: true`); you cannot merge it.");
    await e.db.close();
  });

  test("a project with no repository sends a policy with no Git access", async () => {
    const e = await environment();
    const item = await e.readyItem("Work with no repository");
    await e.dispatch.start(e.owner, e.project.id, item.id);
    expect(e.sand.createCalls[0]?.repos).toEqual([]);
    expect(e.sand.createCalls[0]?.policy).toEqual({ git: "none", repositories: [] });
    expect(e.sand.createCalls[0]?.prompt).toContain("no repository access");
    await e.db.close();
  });

  test("one open dispatch per item; labels, request id, first prompt, and requester are persisted", async () => {
    const e = await environment();
    const item = await e.readyItem("Build the parser");
    const dispatch = await e.dispatch.start(e.owner, e.project.id, item.id);

    expect(dispatch.state).toBe("active");
    expect(dispatch.requestedBy).toBe(e.owner.id);
    expect(dispatch.runs).toHaveLength(1);
    expect(e.sand.createCalls).toHaveLength(1);
    expect(e.sand.createCalls[0]).toMatchObject({
      clientRequestId: dispatch.id,
      personId: e.owner.id,
      title: item.title,
      labels: {
        "orchestra.project": e.project.id,
        "orchestra.item": item.id,
        "orchestra.dispatch": dispatch.id,
      },
    });
    expect(e.sand.createCalls[0]?.prompt.startsWith(`${item.title}\n\n${item.description}\n\nGit: `)).toBe(true);
    expect((await e.dispatch.getForItem(e.owner, e.project.id, item.id))?.id).toBe(dispatch.id);
    expect(await e.dispatch.list(e.owner, e.project.id)).toHaveLength(1);
    expect(await errorCode(e.dispatch.start(e.owner, e.project.id, item.id))).not.toBeNull();
    expect(e.sand.createCalls).toHaveLength(1);
  });

  test("an event consumed while requested is recovered immediately after activation", async () => {
    const e = await environment();
    const item = await e.readyItem("Requested event race");
    e.sand.afterCreate = async (input, made) => {
      e.sand.setOutcome(made.sessionId, "done");
      e.sand.feedEvents.push(dispatchEvent({ id: input.dispatchId, ...made }, 1, "prompt.done"));
      await e.dispatch.consumeEventsOnce();
    };

    const dispatch = await e.dispatch.start(e.owner, e.project.id, item.id);

    expect(dispatch).toMatchObject({ state: "settled", result: "submitted" });
    expect(await e.db.get<{ cursor: number }>("SELECT cursor FROM dispatch_event_cursor WHERE id = 1")).toEqual({ cursor: 1 });
  });

  test("legacy auto pickup settings are treated as manual and retained", async () => {
    const e = await environment();
    const item = await e.readyItem("Legacy automatic item");
    await e.db.run(
      "INSERT INTO dispatch_settings (project_id, pickup, cap, retry_limit, backoff_start_ms, start_limit_ms, version) VALUES (?, 'auto', 1, 1, 120000, 120000, 1)",
      e.project.id,
    );

    expect(await e.dispatch.getSettings(e.owner, e.project.id)).toMatchObject({ pickup: "manual", cap: 1 });
    await e.dispatch.tick();

    expect(e.sand.createCalls).toHaveLength(0);
    expect(await e.dispatch.getForItem(e.owner, e.project.id, item.id)).toBeNull();
    expect(await e.db.get<{ pickup: string }>("SELECT pickup FROM dispatch_settings WHERE project_id = ?", e.project.id)).toEqual({ pickup: "auto" });
    expect((await e.work.get(e.owner, e.project.id, item.id)).state).toBe("ready");
    expect((await e.dispatch.start(e.owner, e.project.id, item.id)).state).toBe("active");
  });

  test("settings reject new automatic pickup", async () => {
    const e = await environment();
    expect(await errorCode(e.dispatch.setSettings(e.owner, e.project.id, e.settings({ pickup: "auto" })))).toBe("invalid_input");
  });

  test("manual dispatch obeys the cap", async () => {
    const e = await environment();
    await e.dispatch.setSettings(e.owner, e.project.id, e.settings({ cap: 1 }));
    const first = await e.readyItem("Capped one");
    const second = await e.readyItem("Capped two");
    await e.dispatch.start(e.owner, e.project.id, first.id);
    expect(await errorCode(e.dispatch.start(e.owner, e.project.id, second.id))).toBe("limit_reached");
    expect(e.sand.createCalls).toHaveLength(1);
  });

  test("claim failure stops the created session and settles start_failed", async () => {
    const e = await environment();
    const item = await e.readyItem("Race for claim");
    e.sand.beforeCreate = async () => {
      const current = await e.work.get(e.owner, e.project.id, item.id);
      await e.work.claim(e.owner, item.id, { sessionId: "other-session", expectedVersion: current.version });
    };

    const result = await e.dispatch.start(e.owner, e.project.id, item.id);
    expect(result.state).toBe("settled");
    expect(result.result).toBe("start_failed");
    expect(result.runs[0]?.endCode).toBe("claim_failed");
    expect(e.sand.stopCalls).toHaveLength(1);
    expect(e.sand.stopCalls[0]?.sessionId).toBe(result.sessionId!);
  });

  test("requested past the start limit settles start_failed and leaves the item ready", async () => {
    const e = await environment();
    await e.dispatch.setSettings(e.owner, e.project.id, e.settings({ startLimitMs: 30_000 }));
    const item = await e.readyItem("Start timeout");
    e.sand.nextCreateError = new Error("temporary network failure");
    expect((await e.dispatch.start(e.owner, e.project.id, item.id)).state).toBe("requested");
    e.advance(30_001);
    await e.dispatch.tick();

    const final = await e.dispatch.getForItem(e.owner, e.project.id, item.id);
    expect(final?.state).toBe("settled");
    expect(final?.result).toBe("start_failed");
    expect((await e.work.get(e.owner, e.project.id, item.id)).state).toBe("ready");
  });

  test("done submits the work item for review", async () => {
    const e = await environment();
    const item = await e.readyItem("Finish report");
    const active = await e.dispatch.start(e.owner, e.project.id, item.id);
    emitDispatchEvent(e.sand, active, "prompt.done");
    await e.dispatch.consumeEventsOnce();

    const settled = await e.dispatch.getForItem(e.owner, e.project.id, item.id);
    expect(settled?.state).toBe("settled");
    expect(settled?.result).toBe("submitted");
    const submitted = await e.work.get(e.owner, e.project.id, item.id);
    expect(submitted.state).toBe("in_review");
    // A project with no repository: the session has no branch rule.
    expect(submitted.submission).toMatchObject({ kind: "report", ref: active.sessionId, branch: null });
  });
  test("a held dispatch with a pull request can be submitted by a member", async () => {
    const e = await environment();
    await e.store.setMember(e.owner, e.project.id, "bob", "member");
    const member: Caller = { id: "bob", tenant: "test", login: "bob@test.local" };
    const item = await e.readyItem("Submit held work");
    const active = await e.dispatch.start(e.owner, e.project.id, item.id);
    emitDispatchEvent(e.sand, active, "prompt.failed", "unexpected_failure");
    await e.dispatch.consumeEventsOnce();

    const held = await e.dispatch.getForItem(e.owner, e.project.id, item.id);
    expect(held).toMatchObject({ state: "held", result: "unknown", runs: [{ endCode: "unknown" }] });
    let current = await e.work.get(e.owner, e.project.id, item.id);
    expect(await errorCode(e.dispatch.submitHeldForReview(member, e.project.id, item.id, current.version))).toBe("invalid_transition");

    const pullRequest = {
      host: "github.com", repository: "acme/api", number: 12, url: "https://github.com/acme/api/pull/12",
      head: `orchestra/${item.id}/fix`, base: "main", draft: true, sandboxId: "sbx-1",
    };
    e.sand.feedEvents.push({
      cursor: 2, sessionId: active.sessionId!, type: "pull_request.opened", labels: { "orchestra.dispatch": active.id },
      at: new Date(START + 2).toISOString(), pullRequest,
    });
    await e.dispatch.consumeEventsOnce();
    const card = (await e.dispatch.needsYou(member)).find((candidate) => candidate.kind === "dispatch_held");
    expect(card).toMatchObject({ kind: "dispatch_held", canSubmitForReview: true, pullRequests: [{ number: 12 }] });

    const app = createApp({
      store: e.store, work: e.work, dispatch: e.dispatch,
      auth: { mode: "dev", authenticate: async () => member }, webConfig: { mode: "dev" },
    });
    const response = await app(new Request(`http://orchestra.test/v1/projects/${e.project.id}/work/${item.id}/dispatch/submit`, {
      method: "POST", headers: { authorization: "Bearer test", "content-type": "application/json" },
      body: JSON.stringify({ expectedVersion: current.version }),
    }));
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ id: item.id, state: "in_review" });

    current = await e.work.get(e.owner, e.project.id, item.id);
    expect(current.submission).toMatchObject({ ref: active.sessionId, pullRequests: [{ number: 12, url: pullRequest.url }] });
    expect(await e.dispatch.getForItem(e.owner, e.project.id, item.id)).toMatchObject({
      state: "settled", result: "submitted", runs: [{ endCode: "unknown" }],
    });
    expect((await e.dispatch.needsYou(e.owner)).some((candidate) => candidate.kind === "dispatch_held")).toBe(false);
    await e.db.close();
  });

  test("a submission has the branch rule of its session, in the item and in the list", async () => {
    const e = await environment();
    await e.store.addProjectRepo(e.owner, e.project.id, { repo: "https://github.com/acme/first.git" });
    await e.store.addProjectRepo(e.owner, e.project.id, { repo: "https://dev.azure.com/acme/Platform/_git/api" });
    const item = await e.readyItem("Open a pull request");
    const active = await e.dispatch.start(e.owner, e.project.id, item.id);
    // A repository added after the start is not in the policy of the session, thus not in the submission.
    await e.store.addProjectRepo(e.owner, e.project.id, { repo: "acme/later" });
    emitDispatchEvent(e.sand, active, "prompt.done");
    await e.dispatch.consumeEventsOnce();

    const branch = { prefix: `orchestra/${item.id}/`, repositories: ["acme/first", "dev.azure.com/acme/Platform/api"] };
    const submitted = await e.work.get(e.owner, e.project.id, item.id);
    expect(submitted.submission).toEqual({ kind: "report", ref: active.sessionId!, submittedAt: new Date(START).toISOString(), branch, pullRequests: [] });
    const listed = (await e.work.list(e.owner, e.project.id)).find((entry) => entry.id === item.id);
    expect(listed?.submission).toEqual(submitted.submission);

    // A submission from 5.5.0 and earlier has no branch row: it still reads, with branch null.
    const old = await e.readyItem("Old submission");
    await e.db.exec(`INSERT INTO work_submissions (item_id, output_kind, output_ref, submitted_at) VALUES ('${old.id}', 'report', 'ses_old', '${new Date(START).toISOString()}')`);
    expect((await e.work.get(e.owner, e.project.id, old.id)).submission).toEqual({ kind: "report", ref: "ses_old", submittedAt: new Date(START).toISOString(), branch: null, pullRequests: [] });
    expect((await e.work.list(e.owner, e.project.id)).find((entry) => entry.id === old.id)?.submission?.branch).toBeNull();
    await e.db.close();
  });

  test("failure codes follow the V4 retry and hold table", async () => {
    const retryable = ["session_timeout", "turn_timeout", "finish_timeout", "sandbox_lost", "boot_timeout", "start_timeout"];
    for (const code of retryable) {
      const e = await environment();
      const item = await e.readyItem(`Retry ${code}`);
      const active = await e.dispatch.start(e.owner, e.project.id, item.id);
      emitDispatchEvent(e.sand, active, "prompt.failed", code);
      await e.dispatch.consumeEventsOnce();
      const waiting = await e.dispatch.getForItem(e.owner, e.project.id, item.id);
      expect(waiting?.state).toBe("retry_wait");
      expect(waiting?.result).toBe(code);
    }
    for (const code of ["harness_error", "bad_env", "protocol_mismatch", "unexpected_failure"]) {
      const e = await environment();
      const item = await e.readyItem(`Hold ${code}`);
      const active = await e.dispatch.start(e.owner, e.project.id, item.id);
      emitDispatchEvent(e.sand, active, "prompt.failed", code);
      await e.dispatch.consumeEventsOnce();
      const held = await e.dispatch.getForItem(e.owner, e.project.id, item.id);
      expect(held?.state).toBe("held");
      expect(held?.result).toBe(code === "unexpected_failure" ? "unknown" : code);
    }
    const cancelled = await environment();
    const item = await cancelled.readyItem("Canceled failure");
    const active = await cancelled.dispatch.start(cancelled.owner, cancelled.project.id, item.id);
    emitDispatchEvent(cancelled.sand, active, "prompt.failed", "cancelled");
    await cancelled.dispatch.consumeEventsOnce();
    expect((await cancelled.dispatch.getForItem(cancelled.owner, cancelled.project.id, item.id))?.result).toBe("cancelled");
  });

  test("retry backoff doubles and exhausted retries hold", async () => {
    const e = await environment();
    await e.dispatch.setSettings(e.owner, e.project.id, e.settings({ retryLimit: 2 }));
    const item = await e.readyItem("Exhaust retry budget");
    let active = await e.dispatch.start(e.owner, e.project.id, item.id);

    emitDispatchEvent(e.sand, active, "prompt.failed", "sandbox_lost");
    await e.dispatch.consumeEventsOnce();
    let dispatch = await e.dispatch.getForItem(e.owner, e.project.id, item.id);
    expect(Date.parse(dispatch!.nextAt!) - e.now().getTime()).toBe(120_000);

    e.advance(120_000);
    await e.dispatch.tick();
    active = (await e.dispatch.getForItem(e.owner, e.project.id, item.id))!;
    expect(active.state).toBe("active");
    emitDispatchEvent(e.sand, active, "prompt.failed", "sandbox_lost");
    await e.dispatch.consumeEventsOnce();
    dispatch = await e.dispatch.getForItem(e.owner, e.project.id, item.id);
    expect(Date.parse(dispatch!.nextAt!) - e.now().getTime()).toBe(240_000);

    e.advance(240_000);
    await e.dispatch.tick();
    active = (await e.dispatch.getForItem(e.owner, e.project.id, item.id))!;
    emitDispatchEvent(e.sand, active, "prompt.failed", "sandbox_lost");
    await e.dispatch.consumeEventsOnce();
    dispatch = await e.dispatch.getForItem(e.owner, e.project.id, item.id);
    expect(dispatch?.state).toBe("held");
    expect(dispatch?.tries).toBe(3);
    expect(dispatch?.runs).toHaveLength(3);
  });

  test("held dispatch resumes as a new try; a person can cancel it", async () => {
    const e = await environment();
    const item = await e.readyItem("Resume held item");
    const active = await e.dispatch.start(e.owner, e.project.id, item.id);
    emitDispatchEvent(e.sand, active, "prompt.failed", "harness_error");
    await e.dispatch.consumeEventsOnce();
    const held = await e.dispatch.resume(e.owner, e.project.id, item.id);

    expect(held.state).toBe("active");
    expect(held.tries).toBe(2);
    expect(e.sand.createCalls[1]?.clientRequestId).toBe(`${held.id}-2`);
    const canceled = await e.dispatch.cancel(e.owner, e.project.id, item.id);
    expect(canceled.state).toBe("settled");
    expect(canceled.result).toBe("cancelled");
    expect(e.sand.stopCalls.some((call) => call.sessionId === held.sessionId)).toBe(true);
    expect((await e.work.get(e.owner, e.project.id, item.id)).state).toBe("ready");
  });

  test("work cancellation settles the dispatch and interrupts its session", async () => {
    const e = await environment();
    const item = await e.readyItem("Cancel running work");
    const active = await e.dispatch.start(e.owner, e.project.id, item.id);
    const current = await e.work.get(e.owner, e.project.id, item.id);
    await e.work.cancel(e.owner, item.id, current.version, "person_cancelled");
    await e.dispatch.tick();

    const canceled = await e.dispatch.getForItem(e.owner, e.project.id, item.id);
    expect(canceled?.state).toBe("settled");
    expect(canceled?.result).toBe("cancelled");
    expect(e.sand.stopCalls.some((call) => call.sessionId === active.sessionId)).toBe(true);
    expect((await e.work.get(e.owner, e.project.id, item.id)).state).toBe("cancelled");
  });

  test("a missing Sand grant makes a held dispatch and a sand_grant card", async () => {
    const e = await environment();
    const item = await e.readyItem("Needs Sand grant");
    e.sand.nextCreateError = new SandApiError(403, "forbidden", "the person did not let the service act for them");
    const held = await e.dispatch.start(e.owner, e.project.id, item.id);

    expect(held.state).toBe("held");
    expect(held.result).toBe("no_grant");
    expect(await e.dispatch.needsYou(e.owner)).toMatchObject([{ kind: "sand_grant", itemId: item.id, dispatchId: held.id }]);
  });

  test("a permanent Sand refusal holds the dispatch with the Sand code; a busy Sand does not", async () => {
    const e = await environment();
    const refused = await e.readyItem("Repository outside the list");
    e.sand.nextCreateError = new SandApiError(403, "not_allowed", "acme/secret is not in the list of the deployment");
    const held = await e.dispatch.start(e.owner, e.project.id, refused.id);
    expect(held.state).toBe("held");
    expect(held.result).toBe("sand_not_allowed");
    expect(await e.dispatch.needsYou(e.owner)).toMatchObject([{ kind: "dispatch_held", itemId: refused.id, reason: "sand_not_allowed" }]);

    const busy = await e.readyItem("Sand is busy");
    e.sand.nextCreateError = new SandApiError(429, "rate_limited", "too many requests");
    const waiting = await e.dispatch.start(e.owner, e.project.id, busy.id);
    expect(waiting.state).toBe("requested");
    expect(waiting.result).toBeNull();
    await e.db.close();
  });

  test("network errors leave requested or active dispatch state unchanged", async () => {
    const e = await environment();
    const requestedItem = await e.readyItem("Network before create");
    e.sand.nextCreateError = new Error("network unavailable");
    const requested = await e.dispatch.start(e.owner, e.project.id, requestedItem.id);
    expect(requested.state).toBe("requested");
    expect(requested.tries).toBe(0);

    const activeItem = await e.readyItem("Network during poll");
    const active = await e.dispatch.start(e.owner, e.project.id, activeItem.id);
    e.sand.nextWaitError = new Error("network unavailable");
    e.advance(5 * 60_000 + 1);
    await e.dispatch.consumeEventsOnce();
    const after = await e.dispatch.getForItem(e.owner, e.project.id, activeItem.id);
    expect(after?.state).toBe("active");
    expect(after?.version).toBe(active.version);
  });

  test("event feed network failures leave even terminal sessions unsettled", async () => {
    const e = await environment();
    const item = await e.readyItem("Feed network failure");
    const active = await e.dispatch.start(e.owner, e.project.id, item.id);
    e.sand.setOutcome(active.sessionId!, "done");
    e.sand.nextEventsError = new Error("network unavailable");

    expect(await errorCode(e.dispatch.consumeEventsOnce())).toBe("network unavailable");
    const after = await e.dispatch.getForItem(e.owner, e.project.id, item.id);
    expect(after).toMatchObject({ state: "active", version: active.version, runs: [{ endCode: null }] });
  });

  test("a new store on the same database continues and settles an active session", async () => {
    const e = await environment();
    const item = await e.readyItem("Restart recovery");
    const active = await e.dispatch.start(e.owner, e.project.id, item.id);
    emitDispatchEvent(e.sand, active, "prompt.done");
    const restarted = e.makeDispatch();
    await restarted.consumeEventsOnce();

    expect((await restarted.getForItem(e.owner, e.project.id, item.id))?.result).toBe("submitted");
    expect((await e.work.get(e.owner, e.project.id, item.id)).state).toBe("in_review");
  });

  test("an interrupt event settles its active dispatch in one consumer turn", async () => {
    const e = await environment();
    const item = await e.readyItem("Feed interruption");
    const active = await e.dispatch.start(e.owner, e.project.id, item.id);
    e.sand.feedEvents.push(dispatchEvent(active, 1, "prompt.interrupted"));

    await e.dispatch.consumeEventsOnce();

    const settled = await e.dispatch.getForItem(e.owner, e.project.id, item.id);
    expect(settled).toMatchObject({ state: "settled", result: "cancelled", runs: [{ endCode: "cancelled" }] });
  });

  test("session deletion settles cancelled", async () => {
    const e = await environment();
    const item = await e.readyItem("Deleted Sand session");
    const active = await e.dispatch.start(e.owner, e.project.id, item.id);
    e.sand.feedEvents.push({ ...dispatchEvent(active, 1, "session.deleted"), status: "archived" });

    await e.dispatch.consumeEventsOnce();

    expect((await e.dispatch.getForItem(e.owner, e.project.id, item.id))?.result).toBe("cancelled");
  });

  test("request rows show the open requests and a card for the requester, and clear on the answer and the prompt end", async () => {
    const e = await environment();
    await e.store.setMember(e.owner, e.project.id, "bob", "member");
    const bob: Caller = { id: "bob", tenant: "test", login: "bob@test.local" };
    const item = await e.readyItem("Agent asks");
    const active = await e.dispatch.start(e.owner, e.project.id, item.id);
    const request = (type: ServiceEvent["type"], requestId?: string, requestKind?: string): void => {
      const cursor = (e.sand.feedEvents.at(-1)?.cursor ?? 0) + 1;
      const { promptId: _promptId, ...event } = dispatchEvent(active, cursor, type);
      e.sand.feedEvents.push({ ...event, ...(requestId ? { requestId } : {}), ...(requestKind ? { requestKind } : {}) });
    };
    request("request.opened", "req-1", "question");
    await e.dispatch.consumeEventsOnce();

    let detail = await e.dispatch.getForItem(e.owner, e.project.id, item.id);
    expect(detail).toMatchObject({ state: "active", openRequests: [{ requestId: "req-1", kind: "question", escalated: false, parked: false }] });
    expect(await e.dispatch.needsYou(e.owner)).toEqual([{
      kind: "dispatch_question", projectId: e.project.id, itemId: item.id, title: "Agent asks", dispatchId: active.id,
      sessionId: active.sessionId!, requestKind: "question", since: new Date(START + 1).toISOString(),
    }]);
    // Only the person who started the dispatch can answer (question route human): no card for another member.
    expect(await e.dispatch.needsYou(bob)).toEqual([]);
    expect((await e.dispatch.getForItem(bob, e.project.id, item.id))?.openRequests).toHaveLength(1);

    request("request.escalated", "req-1");
    request("session.parked");
    request("request.opened", "req-1", "question");
    await e.dispatch.consumeEventsOnce();
    detail = await e.dispatch.getForItem(e.owner, e.project.id, item.id);
    expect(detail?.openRequests).toEqual([{ requestId: "req-1", kind: "question", openedAt: new Date(START + 1).toISOString(), escalated: true, parked: true }]);

    request("request.answered", "req-1");
    await e.dispatch.consumeEventsOnce();
    expect((await e.dispatch.getForItem(e.owner, e.project.id, item.id))?.openRequests).toEqual([]);
    expect(await e.dispatch.needsYou(e.owner)).toEqual([]);

    request("request.opened", "req-2", "plan");
    request("request.opened", "req-3", "permission");
    request("request.canceled", "req-3");
    await e.dispatch.consumeEventsOnce();
    expect((await e.dispatch.getForItem(e.owner, e.project.id, item.id))?.openRequests.map((open) => open.requestId)).toEqual(["req-2"]);
    expect(await e.dispatch.needsYou(e.owner)).toMatchObject([{ kind: "dispatch_question", requestKind: "plan" }]);

    emitDispatchEvent(e.sand, active, "prompt.done");
    await e.dispatch.consumeEventsOnce();
    detail = await e.dispatch.getForItem(e.owner, e.project.id, item.id);
    expect(detail).toMatchObject({ state: "settled", result: "submitted", openRequests: [] });
    expect(await e.db.all("SELECT * FROM sand_requests")).toEqual([]);
    expect(await e.dispatch.needsYou(e.owner)).toEqual([]);
  });

  test("a request row of a session that is not the current try changes nothing", async () => {
    const e = await environment();
    const item = await e.readyItem("Old session asks");
    const active = await e.dispatch.start(e.owner, e.project.id, item.id);
    e.sand.feedEvents.push({ ...dispatchEvent({ ...active, sessionId: "sand_other" }, 1, "request.opened"), requestId: "req-1", requestKind: "question" });
    e.sand.feedEvents.push({ ...dispatchEvent(active, 2, "request.opened"), labels: {}, requestId: "req-2", requestKind: "question" });
    await e.dispatch.consumeEventsOnce();

    expect((await e.dispatch.getForItem(e.owner, e.project.id, item.id))?.openRequests).toEqual([]);
    expect(await e.dispatch.needsYou(e.owner)).toEqual([]);
  });

  test("pull request rows reach the submission, the list, the dispatch and the review card; other rows change nothing", async () => {
    const e = await environment();
    await e.store.addProjectRepo(e.owner, e.project.id, { repo: "acme/api" });
    const item = await e.readyItem("Open a pull request");
    const active = await e.dispatch.start(e.owner, e.project.id, item.id);
    const opened = (cursor: number, pullRequest: unknown, labels: Record<string, string> = { "orchestra.dispatch": active.id }): ServiceEvent => ({
      cursor, sessionId: active.sessionId!, type: "pull_request.opened", labels, at: new Date(START + cursor).toISOString(), pullRequest,
    });
    const github = {
      host: "github.com", repository: "acme/api", number: 7, url: "https://github.com/acme/api/pull/7",
      head: `orchestra/${item.id}/fix`, base: "main", draft: true, sandboxId: "sbx-1",
    };
    e.sand.feedEvents.push(
      // A field that Orchestra does not know (on the row and in the pull request) is ignored.
      { ...opened(1, { ...github, reviewers: ["octo"] }), ...{ later: "field" } } as ServiceEvent,
      // The same pull request again: a null value does not replace a known value.
      opened(2, { ...github, head: null, base: null, draft: false }),
      // Not https, a script address, a missing number: Orchestra keeps nothing.
      opened(3, { ...github, number: 8, url: "http://github.com/acme/api/pull/8" }),
      opened(4, { ...github, number: 9, url: "javascript:alert(1)" }),
      opened(5, { ...github, number: undefined }),
      // A row of a session that is not of Orchestra, and a row type that Orchestra does not know.
      opened(6, { ...github, number: 10, url: "https://github.com/acme/api/pull/10" }, {}),
      { ...dispatchEvent(active, 7, "prompt.started"), type: "pull_request.merged" as ServiceEvent["type"] },
      dispatchEvent(active, 8, "prompt.done"),
      // A pull request of an Azure DevOps repository, after the end of the prompt (the feed order can differ).
      opened(9, {
        host: "dev.azure.com", repository: "dev.azure.com/acme/Platform/api", number: 31,
        url: "https://dev.azure.com/acme/Platform/_git/api/pullrequest/31", head: null, base: null, draft: null, sandboxId: "sbx-1",
      }),
    );
    await e.dispatch.consumeEventsOnce();
    await e.dispatch.consumeEventsOnce();
    expect(e.sand.eventCalls.at(-1)?.after).toBe(9);

    const pullRequests = [
      { url: github.url, repository: "acme/api", number: 7, head: `orchestra/${item.id}/fix`, base: "main", draft: false },
      { url: "https://dev.azure.com/acme/Platform/_git/api/pullrequest/31", repository: "dev.azure.com/acme/Platform/api", number: 31, head: null, base: null, draft: null },
    ];
    const submitted = await e.work.get(e.owner, e.project.id, item.id);
    expect(submitted.state).toBe("in_review");
    expect(submitted.submission?.pullRequests).toEqual(pullRequests);
    // The branch rule stays in the submission: the web app uses it only when no pull request is known.
    expect(submitted.submission?.branch).toEqual({ prefix: `orchestra/${item.id}/`, repositories: ["acme/api"] });
    expect((await e.work.list(e.owner, e.project.id)).find((entry) => entry.id === item.id)?.submission?.pullRequests).toEqual(pullRequests);
    expect((await e.dispatch.getForItem(e.owner, e.project.id, item.id))?.pullRequests).toEqual(pullRequests);

    // The review is overdue: the Needs you card has the submission with the pull requests.
    e.advance(24 * 60 * 60_000 + 1);
    await e.work.sweep();
    expect((await e.work.needsYou(e.owner)).find((card) => card.kind === "timed_out")).toMatchObject({
      kind: "timed_out", reason: "review", itemId: item.id, submission: { ref: active.sessionId, pullRequests },
    });
    await e.db.close();
  });

  test("the session snapshot of a poll also gives the pull requests (an older Sand gives none)", async () => {
    const e = await environment();
    const item = await e.readyItem("Polled pull request");
    const active = await e.dispatch.start(e.owner, e.project.id, item.id);
    e.sand.setOutcome(active.sessionId!, "done");
    e.sand.outcomes.get(active.sessionId!)!.session.pullRequests = [{
      host: "github.com", repository: "acme/api", number: 3, url: "https://github.com/acme/api/pull/3", head: "orchestra/x/y", base: "main",
      draft: null, createdAt: new Date(START).toISOString(),
    }];
    expect(await e.dispatch.reconcile()).toBe(true);
    expect((await e.work.get(e.owner, e.project.id, item.id)).submission?.pullRequests).toEqual([
      { url: "https://github.com/acme/api/pull/3", repository: "acme/api", number: 3, head: "orchestra/x/y", base: "main", draft: null },
    ]);

    // Sand 0.35.0 and older: no pullRequests in the snapshot, and no feed row. The submission has none.
    const older = await e.readyItem("Older Sand");
    const olderRun = await e.dispatch.start(e.owner, e.project.id, older.id);
    e.sand.setOutcome(olderRun.sessionId!, "done");
    expect(await e.dispatch.reconcile()).toBe(true);
    expect((await e.work.get(e.owner, e.project.id, older.id)).submission).toMatchObject({ ref: olderRun.sessionId, pullRequests: [] });
    await e.db.close();
  });

  test("a Sand session limit holds the dispatch with the reason and gives a card", async () => {
    const e = await environment();
    const first = await e.readyItem("Long task");
    const second = await e.readyItem("Many turns");
    const deadline = await e.dispatch.start(e.owner, e.project.id, first.id);
    const turns = await e.dispatch.start(e.owner, e.project.id, second.id);
    expect(e.sand.createCalls.map((call) => call.limits)).toEqual([{ timeoutSeconds: 43_200 }, { timeoutSeconds: 43_200 }]);

    e.sand.feedEvents.push({ ...dispatchEvent(deadline, 1, "request.opened"), requestId: "req-1", requestKind: "question" });
    emitDispatchEvent(e.sand, deadline, "prompt.interrupted", "deadline");
    e.sand.feedEvents.push({ ...dispatchEvent({ ...deadline, promptId: null }, 3, "session.ended", "deadline"), status: "archived" });
    e.sand.feedEvents.push({ ...dispatchEvent({ ...turns, promptId: null }, 4, "session.ended", "turn_limit"), status: "archived" });
    await e.dispatch.consumeEventsOnce();

    expect(await e.dispatch.getForItem(e.owner, e.project.id, first.id)).toMatchObject({
      state: "held", result: "deadline", openRequests: [], runs: [{ endCode: "deadline" }],
    });
    expect(await e.dispatch.getForItem(e.owner, e.project.id, second.id)).toMatchObject({
      state: "held", result: "turn_limit", runs: [{ endCode: "turn_limit" }],
    });
    expect((await e.work.get(e.owner, e.project.id, first.id)).state).toBe("ready");
    // Both cards have the same time; the order then follows the item ids, so check each card by its item.
    const reasons = new Map((await e.dispatch.needsYou(e.owner)).map((card) => [card.itemId, card.kind === "dispatch_held" ? card.reason : card.kind]));
    expect(reasons).toEqual(new Map([[first.id, "deadline"], [second.id, "turn_limit"]]));
  });

  test("a poll that finds a session limit holds the dispatch with the reason", async () => {
    const e = await environment();
    const item = await e.readyItem("Polled limit");
    const active = await e.dispatch.start(e.owner, e.project.id, item.id);
    e.sand.setOutcome(active.sessionId!, "interrupted", "deadline");
    e.sand.nextEventsError = new SandApiError(410, "cursor_expired", "expired", 5);

    await e.dispatch.consumeEventsOnce();

    expect(await e.dispatch.getForItem(e.owner, e.project.id, item.id)).toMatchObject({ state: "held", result: "deadline" });
  });

  test("paused stop stays active, but failed stop without a prompt failure is held unknown", async () => {
    const e = await environment();
    const item = await e.readyItem("Stopped Sand session");
    const active = await e.dispatch.start(e.owner, e.project.id, item.id);
    e.sand.feedEvents.push({ ...dispatchEvent(active, 1, "session.stopped"), status: "paused" });
    await e.dispatch.consumeEventsOnce();
    expect((await e.dispatch.getForItem(e.owner, e.project.id, item.id))?.state).toBe("active");

    e.sand.feedEvents.push({ ...dispatchEvent(active, 2, "session.stopped"), status: "failed" });
    await e.dispatch.consumeEventsOnce();

    expect((await e.dispatch.getForItem(e.owner, e.project.id, item.id))?.state).toBe("held");
    expect((await e.dispatch.getForItem(e.owner, e.project.id, item.id))?.result).toBe("unknown");
  });

  test("a restarted store resumes from the saved feed cursor", async () => {
    const e = await environment();
    const item = await e.readyItem("Feed restart");
    const active = await e.dispatch.start(e.owner, e.project.id, item.id);
    e.sand.feedEvents.push(dispatchEvent(active, 10, "prompt.started"));
    await e.dispatch.consumeEventsOnce();

    const restarted = e.makeDispatch();
    e.sand.feedEvents.push(dispatchEvent(active, 11, "prompt.done"));
    await restarted.consumeEventsOnce();

    expect(e.sand.eventCalls.at(-1)).toMatchObject({ after: 10, label: "" });
    expect((await restarted.getForItem(e.owner, e.project.id, item.id))?.result).toBe("submitted");
  });

  test("duplicate feed events do not settle a dispatch twice", async () => {
    const e = await environment();
    const item = await e.readyItem("Duplicate event");
    const active = await e.dispatch.start(e.owner, e.project.id, item.id);
    const duplicate = dispatchEvent(active, 1, "prompt.canceled");
    e.sand.feedEvents.push(duplicate, structuredClone(duplicate));

    await e.dispatch.consumeEventsOnce();

    const settled = await e.dispatch.getForItem(e.owner, e.project.id, item.id);
    expect(settled?.version).toBe(active.version + 1);
    expect(settled?.runs[0]?.endCode).toBe("cancelled");
  });

  test("events from an old try only advance the cursor", async () => {
    const e = await environment();
    const item = await e.readyItem("Stale try event");
    const first = await e.dispatch.start(e.owner, e.project.id, item.id);
    emitDispatchEvent(e.sand, first, "prompt.failed", "sandbox_lost");
    await e.dispatch.consumeEventsOnce();
    e.advance(120_000);
    await e.dispatch.tick();
    const second = (await e.dispatch.getForItem(e.owner, e.project.id, item.id))!;
    expect(second.tries).toBe(2);

    e.sand.feedEvents.push(dispatchEvent(first, 2, "prompt.failed", "bad_env"));
    await e.dispatch.consumeEventsOnce();

    const unchanged = (await e.dispatch.getForItem(e.owner, e.project.id, item.id))!;
    expect(unchanged).toMatchObject({ state: "active", tries: 2, sessionId: second.sessionId });
    expect(unchanged.runs[1]?.endCode).toBeNull();
  });

  test("cursor expiration polls active dispatches before advancing to Sand's newest cursor", async () => {
    const e = await environment();
    const item = await e.readyItem("Expired event cursor");
    const active = await e.dispatch.start(e.owner, e.project.id, item.id);
    e.sand.nextWaitError = new Error("temporary poll failure");
    e.sand.nextEventsError = new SandApiError(410, "cursor_expired", "event cursor expired", 50);

    expect(await errorCode(e.dispatch.consumeEventsOnce())).toBe("Sand event cursor recovery poll was incomplete");
    expect(await e.db.get<{ cursor: number }>("SELECT cursor FROM dispatch_event_cursor WHERE id = 1")).toEqual({ cursor: 0 });
    expect((await e.dispatch.getForItem(e.owner, e.project.id, item.id))?.state).toBe("active");

    e.sand.setOutcome(active.sessionId!, "done");
    e.sand.nextEventsError = new SandApiError(410, "cursor_expired", "event cursor expired", 50);
    await e.dispatch.consumeEventsOnce();

    expect((await e.dispatch.getForItem(e.owner, e.project.id, item.id))?.result).toBe("submitted");
    expect(await e.db.get<{ cursor: number }>("SELECT cursor FROM dispatch_event_cursor WHERE id = 1")).toEqual({ cursor: 50 });
  });

  test("unseen active sessions use the five-minute poll fallback", async () => {
    const e = await environment();
    const item = await e.readyItem("Unseen feed session");
    const active = await e.dispatch.start(e.owner, e.project.id, item.id);
    e.sand.setOutcome(active.sessionId!, "done");
    e.advance(5 * 60_000 + 1);

    await e.dispatch.consumeEventsOnce();

    expect((await e.dispatch.getForItem(e.owner, e.project.id, item.id))?.result).toBe("submitted");
  });

  test("feed-visible active sessions still receive the five-minute fallback poll", async () => {
    const e = await environment();
    const item = await e.readyItem("Visible feed session fallback");
    const active = await e.dispatch.start(e.owner, e.project.id, item.id);
    e.sand.feedEvents.push(dispatchEvent(active, 1, "prompt.started"));
    await e.dispatch.consumeEventsOnce();
    e.sand.setOutcome(active.sessionId!, "done");
    e.advance(5 * 60_000 + 1);

    await e.dispatch.consumeEventsOnce();

    expect((await e.dispatch.getForItem(e.owner, e.project.id, item.id))?.result).toBe("submitted");
  });

  test("HTTP adapter uses explicit session calls and an app-only event feed", async () => {
    const requests: { url: string; method: string; authorization: string | null; onBehalfOf: string | null; body: string }[] = [];
    let firstRequestId = "";
    let expireEvents = false;
    const fakeFetch = async (url: string, init: RequestInit) => {
      const headers = new Headers(init.headers);
      const request = {
        url,
        method: init.method ?? "GET",
        authorization: headers.get("authorization"),
        onBehalfOf: headers.get("x-sand-on-behalf-of"),
        body: typeof init.body === "string" ? init.body : "",
      };
      requests.push(request);
      const path = new URL(url).pathname;
      if (path === "/v1/repositories/check") {
        return Response.json({ repo: "acme/api", host: "github.com", login: "ok", reachable: true, defaultBranch: "main" });
      }
      if (path === "/v1/events") {
        if (expireEvents) return Response.json({ error: { code: "cursor_expired", message: "expired" }, cursor: 91 }, { status: 410 });
        const after = Number(new URL(url).searchParams.get("after"));
        return Response.json({ events: [], cursor: after, more: false });
      }
      if (request.method === "POST" && path === "/v1/sessions") {
        firstRequestId = (JSON.parse(request.body) as { clientRequestId: string }).clientRequestId;
        return Response.json({ session: { id: "session-1" } }, { status: 201 });
      }
      if (request.method === "GET" && path === "/v1/sessions/session-1") {
        return Response.json({ session: { status: "starting" }, queue: [{ id: "prompt-1", clientRequestId: `${firstRequestId}:first` }] });
      }
      if (path.endsWith("/prompts/prompt-1/wait")) {
        return Response.json({ status: "running", prompt: { error: null }, sessionStatus: "running" });
      }
      if (path.endsWith("/interrupt")) return Response.json({ commandId: "command-1" });
      return Response.json({ error: { code: "not_found", message: "not found" } }, { status: 404 });
    };
    const api = new HttpSandApi({
      baseUrl: "https://sand.example.test",
      tokenProvider: { getToken: async () => "test-token" },
      fetch: fakeFetch,
    });
    const input: CreateSandSessionInput = {
      personId: "person-1", clientRequestId: "dispatch-1", projectId: "project-1", itemId: "item-1", dispatchId: "dispatch-1",
      title: "Task", prompt: "Task\n\nDetails", backend: "azure", harness: "omp",
      labels: { "orchestra.project": "project-1", "orchestra.item": "item-1", "orchestra.dispatch": "dispatch-1" },
      repos: [{ repo: "acme/api", baseBranch: "trunk" }, { repo: "dev.azure.com/acme/Platform/api" }],
      policy: { git: "push-branch", branchPrefix: "orchestra/item-1/", pullRequest: "draft", repositories: ["acme/api", "dev.azure.com/acme/Platform/api"] },
      limits: { timeoutSeconds: 43_200 },
    };
    const created = await api.createSession(input);
    expect(created).toEqual({ sessionId: "session-1", promptId: "prompt-1" });
    expect(JSON.parse(requests[0]!.body)).toMatchObject({
      clientRequestId: "dispatch-1",
      prompt: "Task\n\nDetails",
      sandbox: { new: { name: "orch-dispatch-1-t1" } },
      labels: input.labels,
      repos: input.repos,
      policy: input.policy,
      questions: { route: "human" },
      limits: { timeoutSeconds: 43_200 },
    });
    expect((await api.getSessionState("person-1", created.sessionId)).status).toBe("starting");
    expect((await api.waitPrompt("person-1", created.sessionId, created.promptId)).status).toBe("running");
    await api.stopSession("person-1", created.sessionId, "stop-dispatch-1");
    expect(await api.events(12, "orchestra.dispatch=dispatch-1", 7)).toEqual({ events: [], cursor: 12, more: false });
    expect(await api.events(13, "", 0)).toEqual({ events: [], cursor: 13, more: false });
    expireEvents = true;
    let expired: unknown;
    try { await api.events(12, "orchestra.dispatch=dispatch-1", 7); } catch (error) { expired = error; }
    expect(expired).toBeInstanceOf(SandApiError);
    expect((expired as SandApiError).cursor).toBe(91);
    expect(await api.checkRepo("person-1", "acme/api")).toEqual({
      repo: "acme/api", host: "github.com", login: "ok", reachable: true, defaultBranch: "main",
    });

    expect(requests[0]?.authorization).toBe("Bearer test-token");
    expect(requests[0]?.onBehalfOf).toBe("person-1");
    expect(JSON.parse(requests[0]!.body)).toMatchObject({
      clientRequestId: "dispatch-1",
      prompt: "Task\n\nDetails",
      sandbox: { new: { name: "orch-dispatch-1-t1" } },
      labels: input.labels,
    });
    expect(requests.map((request) => `${request.method} ${new URL(request.url).pathname}`)).toEqual([
      "POST /v1/sessions",
      "GET /v1/sessions/session-1",
      "GET /v1/sessions/session-1",
      "GET /v1/sessions/session-1/prompts/prompt-1/wait",
      "POST /v1/sessions/session-1/interrupt",
      "GET /v1/events",
      "GET /v1/events",
      "GET /v1/events",
      "GET /v1/repositories/check",
    ]);
    expect(requests[5]?.authorization).toBe("Bearer test-token");
    expect(requests[5]?.onBehalfOf).toBeNull();
    expect(new URL(requests[5]!.url).searchParams.get("after")).toBe("12");
    expect(new URL(requests[5]!.url).searchParams.get("label")).toBe("orchestra.dispatch=dispatch-1");
    expect(new URL(requests[5]!.url).searchParams.get("wait")).toBe("7");
    // The request rows (Sand 0.33.0 or later) and the pull request rows (Sand: the release after 0.35.0). An older Sand
    // ignores a value that it does not know; Sand 0.32.0 ignores the parameter.
    expect(new URL(requests[5]!.url).searchParams.get("include")).toBe("requests,pull_requests");
    expect(requests[6]?.onBehalfOf).toBeNull();
    expect(new URL(requests[6]!.url).searchParams.has("label")).toBe(false);
    expect(requests[7]?.onBehalfOf).toBeNull();
    expect(requests[8]?.authorization).toBe("Bearer test-token");
    expect(requests[8]?.onBehalfOf).toBe("person-1");
    expect(new URL(requests[8]!.url).searchParams.get("repo")).toBe("acme/api");
  });
  test("HTTP routes expose settings, start, list, resume, cancel, and item lookup", async () => {
    const e = await environment();
    const item = await e.readyItem("HTTP dispatch");
    const app = createApp({
      store: e.store,
      work: e.work,
      dispatch: e.dispatch,
      auth: { mode: "dev", authenticate: async () => e.owner },
      webConfig: { mode: "dev" },
    });
    const call = (method: string, path: string, value?: unknown) => app(new Request(`http://orchestra.test${path}`, {
      method,
      headers: { authorization: "Bearer test", ...(value === undefined ? {} : { "content-type": "application/json" }) },
      ...(value === undefined ? {} : { body: JSON.stringify(value) }),
    }));
    const settingsPath = `/v1/projects/${e.project.id}/settings/dispatch`;
    expect((await (await call("GET", settingsPath)).json() as { pickup: string }).pickup).toBe("manual");
    expect((await call("PUT", settingsPath, e.settings())).status).toBe(200);
    const refusedAuto = await call("PUT", settingsPath, e.settings({ pickup: "auto" }));
    expect(refusedAuto.status).toBe(400);
    expect(await refusedAuto.json()).toMatchObject({ error: { code: "invalid_input", message: "automatic pickup is no longer supported; use manual" } });
    const startPath = `/v1/projects/${e.project.id}/work/${item.id}/dispatch`;
    const startedResponse = await call("POST", startPath, {});
    expect(startedResponse.status).toBe(201);
    const started = await startedResponse.json() as { id: string; sessionId: string; state: string };
    expect(started.state).toBe("active");
    expect((await call("GET", startPath)).status).toBe(200);
    expect((await (await call("GET", `/v1/projects/${e.project.id}/dispatches`)).json() as { items: unknown[] }).items).toHaveLength(1);

    const active = (await e.dispatch.getForItem(e.owner, e.project.id, item.id))!;
    emitDispatchEvent(e.sand, active, "prompt.failed", "harness_error");
    await e.dispatch.consumeEventsOnce();
    expect((await (await call("POST", `${startPath}/resume`, {})).json() as { state: string }).state).toBe("active");
    expect((await (await call("POST", `${startPath}/cancel`, {})).json() as { result: string }).result).toBe("cancelled");
  });
});

describe("the pull requests of a Sand session", () => {
  test("the session snapshot gives the valid pull requests; an older Sand gives none", async () => {
    let session: Record<string, unknown> = { status: "running" };
    const api = new HttpSandApi({
      baseUrl: "https://sand.example.test",
      tokenProvider: { getToken: async () => "test-token" },
      fetch: async () => Response.json({ session }),
    });
    // Sand 0.35.0 and older: no `pullRequests`.
    expect(await api.getSessionState("person-1", "session-1")).toEqual({ status: "running" });

    const valid = {
      host: "github.com", repository: "acme/api", number: 7, url: "https://github.com/acme/api/pull/7", head: "orchestra/x/fix",
      base: "main", draft: true, sandboxId: "sbx-1", createdAt: "2026-12-14T10:00:00.000Z", updatedAt: "2026-12-14T10:00:00.000Z",
      later: "field",
    };
    session = {
      status: "running",
      pullRequests: [
        valid,
        { ...valid, number: 8, url: "http://github.com/acme/api/pull/8" },
        { ...valid, number: 9, url: "https://user:secret@github.com/acme/api/pull/9" },
        { ...valid, number: 0 },
        { ...valid, repository: "" },
        "not an object",
      ],
    };
    expect(await api.getSessionState("person-1", "session-1")).toEqual({
      status: "running",
      pullRequests: [{
        host: "github.com", repository: "acme/api", number: 7, url: "https://github.com/acme/api/pull/7", head: "orchestra/x/fix",
        base: "main", draft: true, createdAt: "2026-12-14T10:00:00.000Z",
      }],
    });
  });
  test("reads Sand thinking capabilities and configures only the selected level", async () => {
    const calls: { method: string; path: string; person: string | null; body: unknown }[] = [];
    const api = new HttpSandApi({
      baseUrl: "https://sand.example.test",
      tokenProvider: { getToken: async () => "test-token" },
      fetch: async (url, init) => {
        calls.push({
          method: init.method ?? "GET", path: new URL(url).pathname,
          person: new Headers(init.headers).get("x-sand-on-behalf-of"),
          body: typeof init.body === "string" ? JSON.parse(init.body) as unknown : null,
        });
        return init.method === "POST" ? new Response(null, { status: 204 }) : Response.json({
          session: { status: "running", capabilities: ["config.thinking"], config: { thinkingLevels: ["low", "medium"] } },
        });
      },
    });
    expect(await api.getSessionState("person-1", "session-1")).toEqual({
      status: "running", capabilities: ["config.thinking"], thinkingLevels: ["low", "medium"],
    });
    await api.configureSession("person-1", "session-1", { thinking: "medium" });
    expect(calls).toEqual([
      { method: "GET", path: "/v1/sessions/session-1", person: "person-1", body: null },
      { method: "POST", path: "/v1/sessions/session-1/configure", person: "person-1", body: { thinking: "medium" } },
    ]);
  });

  test("only an https address with no user name or password can be a link", () => {
    expect(safePullRequestUrl("https://github.com/acme/api/pull/7")).toBe("https://github.com/acme/api/pull/7");
    for (const value of ["http://github.com/acme/api/pull/7", "javascript:alert(1)", "data:text/html,x", "https://a:b@github.com/x", "not a url", 7, null]) {
      expect(safePullRequestUrl(value)).toBeNull();
    }
  });
});

describe("the dispatch list with detail (?detail=1)", () => {
  /**
   * The web tests read the answers of this server from a fixture (apps/orchestra-web/test/fixtures/dispatches.json), so
   * that they never test a shape the server does not send. This test checks the fixture against the real answers; with
   * ORCHESTRA_WRITE_FIXTURES=1 it writes the fixture again from them.
   */
  const FIXTURE = join(import.meta.dir, "..", "..", "..", "apps", "orchestra-web", "test", "fixtures", "dispatches.json");

  test("the open dispatches first, then the newest settled ones, with runs, open requests and pull requests", async () => {
    const e = await environment();
    const app = createApp({
      store: e.store, work: e.work, dispatch: e.dispatch,
      auth: { mode: "dev", authenticate: async () => e.owner }, webConfig: { mode: "dev" },
    });
    const get = async (query: string) => {
      const response = await app(new Request(`http://orchestra.test/v1/projects/${e.project.id}/dispatches${query}`, { headers: { authorization: "Bearer test" } }));
      return { status: response.status, body: await response.json() as { items: Record<string, unknown>[] } };
    };
    const pullRequest = (number: number) => ({
      host: "github.com", repository: "acme/api", number, url: `https://github.com/acme/api/pull/${number}`,
      head: `orchestra/fix-${number}`, base: "main", draft: true, sandboxId: "sbx-1",
    });
    const feed = (dispatch: { id: string; sessionId: string | null; promptId: string | null }, extra: Partial<ServiceEvent> & { type: ServiceEvent["type"] }) => {
      const cursor = (e.sand.feedEvents.at(-1)?.cursor ?? 0) + 1;
      e.sand.feedEvents.push({ ...dispatchEvent(dispatch, cursor, extra.type), ...extra } as ServiceEvent);
    };

    // An ended dispatch with a pull request, an active one that opened a pull request and asks a question, an item
    // with no dispatch.
    const ended = await e.readyItem("Fix the login page");
    const endedDispatch = await e.dispatch.start(e.owner, e.project.id, ended.id);
    feed(endedDispatch, { type: "pull_request.opened", pullRequest: pullRequest(3) } as never);
    await e.dispatch.consumeEventsOnce();
    e.advance(60_000);
    await e.dispatch.cancel(e.owner, e.project.id, ended.id);
    e.advance(60_000);
    const running = await e.readyItem("Add the export button");
    const runningDispatch = await e.dispatch.start(e.owner, e.project.id, running.id);
    e.advance(60_000);
    feed(runningDispatch, { type: "pull_request.opened", pullRequest: pullRequest(4) } as never);
    const { promptId: _promptId, ...question } = dispatchEvent(runningDispatch, (e.sand.feedEvents.at(-1)?.cursor ?? 0) + 1, "request.opened");
    e.sand.feedEvents.push({ ...question, requestId: "req-1", requestKind: "question" });
    await e.dispatch.consumeEventsOnce();
    await e.readyItem("Write the docs");

    const summaries = await get("");
    const detail = await get("?detail=1");
    expect(summaries.status).toBe(200);
    expect(detail.status).toBe(200);
    // The summaries have no detail fields (the cause of the Overview defect: the web app read them as detail).
    for (const item of summaries.body.items) expect(Object.keys(item).sort()).toEqual(Object.keys(Dispatch.shape).sort());
    expect(summaries.body.items.map((item) => item.title)).toEqual(["Fix the login page", "Add the export button"]);
    expect(detail.body.items.map((item) => item.title)).toEqual(["Add the export button", "Fix the login page"]);
    expect(detail.body.items[0]).toMatchObject({
      state: "active", runs: [{ try: 1, endedAt: null }], openRequests: [{ requestId: "req-1", kind: "question" }], pullRequests: [{ number: 4 }],
    });
    expect(detail.body.items[1]).toMatchObject({ state: "settled", result: "cancelled", openRequests: [], pullRequests: [{ number: 3 }] });
    // The same detail as the item lookup.
    expect(detail.body.items[0]).toEqual(JSON.parse(JSON.stringify(await e.dispatch.getForItem(e.owner, e.project.id, running.id))));
    expect(detail.body.items[1]).toEqual(JSON.parse(JSON.stringify(await e.dispatch.getForItem(e.owner, e.project.id, ended.id))));
    expect((await get("?detail=1&limit=1")).body.items.map((item) => item.title)).toEqual(["Add the export button"]);
    for (const bad of ["?detail=1&limit=0", "?detail=1&limit=201", "?detail=1&limit=x", "?detail=true", "?detail=1&state=active"]) {
      expect((await get(bad)).status).toBe(400);
    }

    // The fixture of the web tests: the real answers, with the random ids replaced by names.
    const names: [string, string][] = [
      [e.project.id, "project-1"], [ended.id, "item-ended"], [running.id, "item-running"],
      [endedDispatch.id, "dispatch-ended"], [runningDispatch.id, "dispatch-running"],
    ];
    let text = JSON.stringify({ summaries: summaries.body, detail: detail.body }, null, 2);
    for (const [id, name] of names) text = text.replaceAll(id, name);
    if (process.env.ORCHESTRA_WRITE_FIXTURES === "1") writeFileSync(FIXTURE, `${text}\n`);
    expect(JSON.parse(text)).toEqual(JSON.parse(readFileSync(FIXTURE, "utf8")));
    await e.db.close();
  });
});
