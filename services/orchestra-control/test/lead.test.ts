import { describe, expect, test } from "bun:test";
import { LEAD_ROLE_OPENING, leadRolePrompt } from "@orchestra/orchestra-contract/lead-prompt.ts";
import {
  Lead,
  LeadDelegationDetail,
  LeadThread,
  LeadTranscript,
  WorkItem,
} from "@orchestra/orchestra-contract";
import { DevAuth } from "../src/auth.ts";
import { openTestDb } from "./test-db.ts";
import { DispatchStore } from "../src/dispatch.ts";
import { LeadStore } from "../src/lead.ts";
import { migrate } from "../src/schema.ts";
import type {
  CreateSandSessionInput,
  RepositoryCheck,
  RepositoryList,
  SandApi,
  SandEventPage,
  SandPromptState,
  SandSessionState,
  SandTranscriptItem,
  ServiceEvent,
} from "../src/sand.ts";
import { SandApiError } from "../src/sand.ts";
import { OrchestraError, type Caller, OrchestraStore } from "../src/store.ts";
import { WorkStore } from "../src/work.ts";
import { createApp } from "../src/app.ts";
import type { Db } from "../src/db.ts";
import type { AgentPlaneApi, ProjectAgentDefinition } from "../src/agentplane.ts";
import { ProjectAgentStore, type AgentSessionLayers } from "../src/project-agents.ts";

const START = Date.parse("2026-11-29T12:00:00.000Z");
type ApiReply = { status: number; body: unknown };
function threadItems(reply: ApiReply): LeadThread[] {
  const body = reply.body;
  if (!body || typeof body !== "object" || !("items" in body) || !Array.isArray(body.items)) throw new Error("expected a lead thread list");
  return body.items.map((item) => LeadThread.parse(item));
}

type SandResult = { prompt: SandPromptState; session: SandSessionState };

class FakeSand implements SandApi {
  readonly createCalls: CreateSandSessionInput[] = [];
  readonly stopCalls: { personId: string; sessionId: string; clientRequestId: string }[] = [];
  readonly sendCalls: { personId: string; sessionId: string; clientRequestId: string; content: string }[] = [];
  readonly configureCalls: { personId: string; sessionId: string; thinking: string }[] = [];
  readonly sessionCapabilities: string[] = [];
  readonly sessionThinkingLevels: string[] = [];
  readonly sessionItemCalls: { personId: string; sessionId: string }[] = [];
  readonly feedEvents: ServiceEvent[] = [];
  readonly items = new Map<string, SandTranscriptItem[]>();
  readonly results = new Map<string, SandResult>();
  private readonly creates = new Map<string, { sessionId: string; promptId: string }>();
  private readonly sentPrompts = new Map<string, string>();

  nextCreateError: unknown = null;
  async createSession(input: CreateSandSessionInput): Promise<{ sessionId: string; promptId: string }> {
    this.createCalls.push(structuredClone(input));
    if (this.nextCreateError !== null) {
      const error = this.nextCreateError;
      this.nextCreateError = null;
      throw error;
    }
    const existing = this.creates.get(input.clientRequestId);
    if (existing) return existing;
    const number = this.creates.size + 1;
    const made = { sessionId: `sand-session-${number}`, promptId: `sand-prompt-${number}` };
    this.creates.set(input.clientRequestId, made);
    this.results.set(`${made.sessionId}:${made.promptId}`, {
      prompt: { status: "running", sessionStatus: "running", error: null },
      session: { status: "running" },
    });
    this.items.set(made.sessionId, []);
    return made;
  }

  async getSessionState(_personId: string, sessionId: string): Promise<SandSessionState> {
    const states = [...this.results.entries()].filter(([key]) => key.startsWith(`${sessionId}:`)).map(([, value]) => value);
    if (!states.length) throw new Error("unknown fake Sand session");
    const status = states.some((value) => value.prompt.status === "running") ? "running" : "archived";
    return {
      status,
      ...(this.sessionCapabilities.length ? { capabilities: [...this.sessionCapabilities] } : {}),
      ...(this.sessionThinkingLevels.length ? { thinkingLevels: [...this.sessionThinkingLevels] } : {}),
    };
  }

  async configureSession(personId: string, sessionId: string, settings: { thinking: string }): Promise<void> {
    this.configureCalls.push({ personId, sessionId, thinking: settings.thinking });
  }

  async waitPrompt(_personId: string, sessionId: string, promptId: string): Promise<SandPromptState> {
    const result = this.results.get(`${sessionId}:${promptId}`);
    if (!result) throw new Error("unknown fake Sand prompt");
    return structuredClone(result.prompt);
  }

  async stopSession(personId: string, sessionId: string, clientRequestId: string): Promise<void> {
    this.stopCalls.push({ personId, sessionId, clientRequestId });
    for (const [key, result] of this.results) {
      if (!key.startsWith(`${sessionId}:`)) continue;
      result.prompt = { status: "interrupted", sessionStatus: "archived", error: null };
      result.session = { status: "archived" };
    }
  }

  async sessionItems(personId: string, sessionId: string): Promise<SandTranscriptItem[]> {
    this.sessionItemCalls.push({ personId, sessionId });
    return structuredClone(this.items.get(sessionId) ?? []);
  }

  async sendPrompt(personId: string, sessionId: string, clientRequestId: string, content: string): Promise<string> {
    const existing = this.sentPrompts.get(clientRequestId);
    if (existing) return existing;
    const promptId = `sand-followup-${this.sentPrompts.size + 1}`;
    this.sentPrompts.set(clientRequestId, promptId);
    this.sendCalls.push({ personId, sessionId, clientRequestId, content });
    this.results.set(`${sessionId}:${promptId}`, {
      prompt: { status: "running", sessionStatus: "running", error: null },
      session: { status: "running" },
    });
    return promptId;
  }

  async events(after: number, label: string, _wait: number): Promise<SandEventPage> {
    const events = this.feedEvents.filter((event) => event.cursor > after && (!label || Object.entries(event.labels).every(([key, value]) => label === `${key}=${value}`)))
      .sort((a, b) => a.cursor - b.cursor);
    return { events: structuredClone(events), cursor: events.at(-1)?.cursor ?? after, more: false };
  }

  async checkRepo(_personId: string, repo: string): Promise<RepositoryCheck> {
    return { repo, host: null, login: "ok", reachable: true, defaultBranch: "main" };
  }

  async listRepositories(_personId: string): Promise<RepositoryList> {
    return { host: null, login: "ok", repositories: [] };
  }

  setPrompt(sessionId: string, promptId: string, status: SandPromptState["status"], error: string | null = null): void {
    const result = this.results.get(`${sessionId}:${promptId}`);
    if (!result) throw new Error("unknown fake Sand prompt");
    const sessionStatus = status === "running" ? "running" : "archived";
    result.prompt = { status, sessionStatus, error };
    result.session = { status: sessionStatus };
  }
}

async function environment(options: { agents?: (db: Db) => AgentSessionLayers } = {}) {
  let clock = START;
  const now = () => new Date(clock);
  const db = openTestDb();
  await migrate(db);
  const store = new OrchestraStore(db, { now });
  const work = new WorkStore(db, { now });
  const owner: Caller = { id: "alice", tenant: "dev", login: "alice@dev.local" };
  const { project } = await store.createProject(owner, { name: "Project leads", clientProjectId: "lead-tests" });
  const sand = new FakeSand();
  const agents = options.agents?.(db);
  const lead = new LeadStore(store, work, sand, { backend: "azure", harness: "omp", now, ...(agents ? { agents } : {}) });
  const dispatch = new DispatchStore(store, work, sand, { backend: "azure", harness: "omp", now, ...(agents ? { agents } : {}) }, lead);
  const handle = createApp({ store, work, dispatch, lead, sand, auth: new DevAuth(), webConfig: { mode: "dev" } });
  const call = async (method: string, path: string, who: string, body?: unknown): Promise<ApiReply> => {
    const response = await handle(new Request(`http://localhost${path}`, {
      method,
      headers: { authorization: `Bearer dev:${who}`, ...(body === undefined ? {} : { "content-type": "application/json" }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    }));
    return { status: response.status, body: await response.json().catch(() => null) };
  };
  const createThread = async (clientThreadId: string, who = "alice", title = "Plan the work") => {
    const response = await call("POST", `/v1/projects/${project.id}/lead/threads`, who, {
      clientThreadId, title, prompt: "Plan the next safe change.",
    });
    expect(response.status).toBe(201);
    return LeadThread.parse(response.body);
  };
  const delegate = async (thread: LeadThread, clientId: string, title = `Task ${clientId}`, prompt = `Brief ${clientId}`) => {
    try {
      return { view: await lead.delegate(owner, thread.id, clientId, { title, prompt }), error: null };
    } catch (error) {
      if (error instanceof OrchestraError) return { view: null, error: error.code };
      throw error;
    }
  };
  return {
    db, store, work, owner, project, sand, lead, dispatch, call, createThread, delegate,
    advance: (milliseconds: number) => { clock += milliseconds; },
    close: () => db.close(),
  };
}

function childEvent(cursor: number, thread: LeadThread, delegationId: string, sessionId: string, type: ServiceEvent["type"], promptId: string): ServiceEvent {
  return {
    cursor, sessionId, promptId, type,
    labels: { "orchestra.project": thread.projectId, "orchestra.thread": thread.id, "orchestra.delegation": delegationId },
    at: new Date(START + cursor * 1000).toISOString(),
  };
}

describe("project leads", () => {
  test("with a team agent, the lead gets the lead persona and the children and dispatch get the worker persona, with the agent's MCP servers", async () => {
    const agent: ProjectAgentDefinition = {
      id: "supply-chain", displayName: "Supply chain", description: "", team: "supply",
      lead: { id: "planner", instructions: "Plan like the supply chain team." },
      worker: { id: "builder", instructions: "Build like the supply chain team." },
      instructions: null,
      mcp: { servers: { ado: { gateway: "ado", tools: ["wit_*"] } } },
    };
    let answer: ProjectAgentDefinition[] | null = [agent];
    const agentPlane: AgentPlaneApi = { projectAgents: async (key) => (key === "project-leads" ? answer : []) };
    let agents: ProjectAgentStore | null = null;
    const e = await environment({ agents: (db) => (agents = new ProjectAgentStore(db, agentPlane)) });
    try {
      // No agent is chosen yet: the session starts as before.
      const before = await e.createThread("agent-thread-0000", "alice", "Before the agent");
      const plain = e.sand.createCalls.find((call) => call.labels["orchestra.thread"] === before.id)!;
      expect([plain.mcp, plain.instructions]).toEqual([undefined, undefined]);

      await agents!.set(e.owner, e.project.id, "supply-chain");
      const thread = await e.createThread("agent-thread-0001", "alice", "With the agent");
      const leadCreate = e.sand.createCalls.find((call) => call.labels["orchestra.thread"] === thread.id && !call.labels["orchestra.delegation"])!;
      expect(leadCreate.instructions).toBe("Plan like the supply chain team.");
      expect(leadCreate.mcp).toEqual({ servers: { ado: { gateway: "ado", tools: ["wit_*"] } } });

      const child = (await e.delegate(thread, "agent-child-0001", "Child", "Do the child task.")).view!;
      await e.lead.tick();
      const childCreate = e.sand.createCalls.find((call) => call.labels["orchestra.delegation"] === child.id)!;
      expect(childCreate.instructions).toBe("Build like the supply chain team.");
      expect(childCreate.mcp).toEqual(leadCreate.mcp);

      // The registry no longer names the project, or Agent Plane does not answer: the session starts as before.
      answer = [];
      const unnamed = await e.createThread("agent-thread-0002", "alice", "Unnamed");
      expect(e.sand.createCalls.find((call) => call.labels["orchestra.thread"] === unnamed.id)!.instructions).toBeUndefined();
      answer = null;
      const down = await e.createThread("agent-thread-0003", "alice", "Agent Plane down");
      expect(e.sand.createCalls.find((call) => call.labels["orchestra.thread"] === down.id)!.mcp).toBeUndefined();
    } finally {
      await e.close();
    }
  });

  test("shows the open requests of the lead and its children, and a session limit fails a child with the reason", async () => {
    const e = await environment();
    try {
      await e.store.setMember(e.owner, e.project.id, "bob", "member");
      const thread = await e.createThread("asks-thread-0001");
      // A quick thread: its card has no work item.
      expect(thread.workItemId).toBeNull();
      const labels = { "orchestra.project": e.project.id, "orchestra.thread": thread.id };
      const at = (cursor: number) => new Date(START + cursor * 1000).toISOString();
      e.sand.feedEvents.push(
        { cursor: 1, sessionId: thread.sessionId!, promptId: "sand-prompt-1", type: "prompt.done", labels, at: at(1) },
        { cursor: 2, sessionId: thread.sessionId!, type: "request.opened", requestId: "lead-req", requestKind: "choice", labels, at: at(2) },
      );
      await e.dispatch.consumeEventsOnce();
      let view = LeadThread.parse((await e.call("GET", `/v1/lead/threads/${thread.id}`, "alice")).body);
      expect(view.openRequests).toEqual([{ requestId: "lead-req", kind: "choice", openedAt: at(2), escalated: false, parked: false }]);
      expect((await e.call("GET", "/v1/needs-you", "alice")).body).toEqual({ items: [{
        kind: "lead_question", projectId: e.project.id, itemId: thread.workItemId, title: thread.title, threadId: thread.id,
        delegationId: null, sessionId: thread.sessionId, requestKind: "choice", since: at(2),
      }] });
      // Only the owner of the lead can answer (question route human): no card for another member.
      expect((await e.call("GET", "/v1/needs-you", "bob")).body).toEqual({ items: [] });

      const first = (await e.delegate(thread, "limit-child-0001", "Long child", "Run long.")).view!;
      const second = (await e.delegate(thread, "turns-child-0001", "Busy child", "Run many turns.")).view!;
      await e.lead.tick();
      const firstDetail = LeadDelegationDetail.parse((await e.call("GET", `/v1/lead/delegations/${first.id}`, "alice")).body);
      const secondDetail = LeadDelegationDetail.parse((await e.call("GET", `/v1/lead/delegations/${second.id}`, "alice")).body);
      expect([firstDetail.state, secondDetail.state]).toEqual(["running", "running"]);
      const childCreates = e.sand.createCalls.filter((call) => call.labels["orchestra.delegation"]);
      expect(childCreates.map((call) => call.limits)).toEqual([{ timeoutSeconds: 43_200 }, { timeoutSeconds: 43_200 }]);
      expect(e.sand.createCalls.find((call) => !call.labels["orchestra.delegation"])?.limits).toBeUndefined();
      const firstPrompt = [...e.sand.results.keys()].find((key) => key.startsWith(`${firstDetail.childSessionId}:`))!.split(":")[1]!;
      e.sand.feedEvents.push({
        ...childEvent(3, thread, first.id, firstDetail.childSessionId!, "request.opened", firstPrompt), requestId: "child-req", requestKind: "permission",
      });
      await e.dispatch.consumeEventsOnce();
      expect(LeadDelegationDetail.parse((await e.call("GET", `/v1/lead/delegations/${first.id}`, "alice")).body).openRequests)
        .toMatchObject([{ requestId: "child-req", kind: "permission" }]);
      expect(((await e.call("GET", "/v1/needs-you", "alice")).body as { items: { delegationId: string | null }[] }).items.map((card) => card.delegationId))
        .toEqual([null, first.id]);

      const { promptId: _first, ...firstEnd } = childEvent(5, thread, first.id, firstDetail.childSessionId!, "session.ended", firstPrompt);
      const { promptId: _second, ...secondEnd } = childEvent(6, thread, second.id, secondDetail.childSessionId!, "session.ended", "");
      e.sand.feedEvents.push(
        { ...childEvent(4, thread, first.id, firstDetail.childSessionId!, "prompt.interrupted", firstPrompt), errorCode: "deadline" },
        { ...firstEnd, errorCode: "deadline", status: "archived" },
        { ...secondEnd, errorCode: "turn_limit", status: "archived" },
      );
      await e.dispatch.consumeEventsOnce();
      const ended = LeadDelegationDetail.parse((await e.call("GET", `/v1/lead/delegations/${first.id}`, "alice")).body);
      expect(ended).toMatchObject({ state: "failed", resultState: "deadline", rollupState: "skipped", openRequests: [] });
      expect(ended.resultSummary).toContain("time limit (12 hours)");
      const turns = LeadDelegationDetail.parse((await e.call("GET", `/v1/lead/delegations/${second.id}`, "alice")).body);
      expect(turns).toMatchObject({ state: "failed", resultState: "turn_limit" });
      expect(turns.resultSummary).toContain("turn limit");

      e.sand.feedEvents.push({ cursor: 7, sessionId: thread.sessionId!, promptId: "sand-prompt-9", type: "prompt.done", labels, at: at(7) });
      await e.dispatch.consumeEventsOnce();
      view = LeadThread.parse((await e.call("GET", `/v1/lead/threads/${thread.id}`, "alice")).body);
      expect(view.openRequests).toEqual([]);
      expect((await e.call("GET", "/v1/needs-you", "alice")).body).toEqual({ items: [] });
    } finally {
      await e.close();
    }
  });

  test("a quick thread makes no work item; its lead starts with no item, label or claim", async () => {
    const e = await environment();
    try {
      const thread = await e.createThread("quick-thread-0001", "alice", "Quick question");
      expect(thread).toMatchObject({ kind: "quick", workItemId: null, state: "open" });
      expect(await e.work.list(e.owner, e.project.id)).toEqual([]);
      const create = e.sand.createCalls.find((call) => call.labels["orchestra.thread"] === thread.id)!;
      expect(create.itemId).toBeNull();
      expect(create.labels).toEqual({ "orchestra.project": e.project.id, "orchestra.thread": thread.id, "orchestra.lead": thread.leadId });
      expect(create.prompt).toContain("This is a quick thread: it has no work item.");
      expect(create.policy).toEqual({ git: "none", repositories: [] });
      expect(await e.db.get("SELECT item_id FROM agent_capabilities WHERE kind = 'lead' AND ref_id = ?", thread.id)).toEqual({ item_id: null });
      expect(await e.db.get("SELECT kind, work_item_id FROM lead_threads WHERE id = ?", thread.id)).toEqual({ kind: "quick", work_item_id: null });
      const audit = await e.db.get<{ details: string }>("SELECT details FROM audit WHERE action = 'lead.thread.created' AND target = ?", thread.id);
      expect(JSON.parse(audit!.details)).toEqual({ kind: "quick" });

      // A retry returns the same thread and makes no second session; other content is a conflict.
      const again = await e.createThread("quick-thread-0001", "alice", "Quick question");
      expect(again.id).toBe(thread.id);
      expect(e.sand.createCalls.filter((call) => call.labels["orchestra.thread"] === thread.id)).toHaveLength(1);
      expect((await e.call("POST", `/v1/projects/${e.project.id}/lead/threads`, "alice", {
        clientThreadId: "quick-thread-0001", title: "Quick question", prompt: "Something else.",
      })).status).toBe(409);

      // The list and the detail carry the kind. A delegation still makes the child's own work item.
      expect(threadItems(await e.call("GET", `/v1/projects/${e.project.id}/lead/threads`, "alice")).map((item) => [item.id, item.kind, item.workItemId]))
        .toEqual([[thread.id, "quick", null]]);
      const child = (await e.delegate(thread, "quick-child-0001", "Child of a quick thread")).view!;
      expect((await e.work.list(e.owner, e.project.id)).map((item) => item.id)).toEqual([child.workItemId]);
    } finally {
      await e.close();
    }
  });

  test("a work thread binds a proposed or ready item; its lead session claims the item", async () => {
    const e = await environment();
    try {
      const proposed = await e.work.create(e.owner, e.project.id, {
        title: "Talk about this", description: "The brief.", priority: 0, clientItemId: "work-thread-item", dependencies: [],
      });
      const body = { clientThreadId: "work-thread-0001", title: "Talk about this", workItemId: proposed.id, prompt: "Help me plan this item." };
      const response = await e.call("POST", `/v1/projects/${e.project.id}/lead/threads`, "alice", body);
      expect(response.status).toBe(201);
      const thread = LeadThread.parse(response.body);
      expect(thread).toMatchObject({ kind: "work", workItemId: proposed.id, state: "open" });
      const create = e.sand.createCalls.find((call) => call.labels["orchestra.thread"] === thread.id)!;
      expect(create.itemId).toBe(proposed.id);
      expect(create.labels).toEqual({
        "orchestra.project": e.project.id, "orchestra.work": proposed.id, "orchestra.thread": thread.id, "orchestra.lead": thread.leadId,
      });
      expect(create.prompt).toContain(`This is a work thread about the work item ${proposed.id}`);
      const item = await e.work.get(e.owner, e.project.id, proposed.id);
      expect(item).toMatchObject({ state: "in_work", claimHolder: thread.sessionId });
      expect(item.transitions.find((transition) => transition.to === "ready")).toMatchObject({ from: "proposed", cause: "lead_promoted" });
      expect(await e.db.get("SELECT item_id FROM agent_capabilities WHERE kind = 'lead' AND ref_id = ?", thread.id)).toEqual({ item_id: proposed.id });
      // No other work item was made.
      expect((await e.work.list(e.owner, e.project.id)).map((row) => row.id)).toEqual([proposed.id]);

      // A retry returns the thread, though its item is claimed now.
      const retry = await e.call("POST", `/v1/projects/${e.project.id}/lead/threads`, "alice", body);
      expect(retry.status).toBe(201);
      expect(LeadThread.parse(retry.body).id).toBe(thread.id);
      // An item in work (here: claimed by that lead) cannot start another work thread.
      const busy = await e.call("POST", `/v1/projects/${e.project.id}/lead/threads`, "alice", { ...body, clientThreadId: "work-thread-0002" });
      expect(busy.status).toBe(409);
      expect((await e.call("POST", `/v1/projects/${e.project.id}/lead/threads`, "alice", { ...body, clientThreadId: "work-thread-0003", workItemId: "wi_missing" })).status).toBe(404);
      expect(threadItems(await e.call("GET", `/v1/projects/${e.project.id}/lead/threads`, "alice")).map((row) => row.kind)).toEqual(["work"]);
    } finally {
      await e.close();
    }
  });

  test("creates work threads from their prompt and applies thinking only when Sand reports it", async () => {
    const e = await environment();
    try {
      const defaultsBefore = Lead.parse((await e.call("GET", `/v1/projects/${e.project.id}/lead`, "alice")).body);
      expect(defaultsBefore).toMatchObject({ defaultKind: "quick", defaultThinking: "medium", instructions: "", projectSettingsVersion: 1 });
      await e.call("GET", "/v1/me", "bob");
      await e.store.setMember(e.owner, e.project.id, "bob", "member");
      const memberLead = Lead.parse((await e.call("GET", `/v1/projects/${e.project.id}/lead`, "bob")).body);

      const settings = {
        autoStart: true, model: null, defaultKind: "work" as const, defaultThinking: "high",
        instructions: "Keep the release notes current.", expectedVersion: defaultsBefore.projectSettingsVersion!,
        expectedLeadVersion: defaultsBefore.version,
      };
      const denied = await e.call("PUT", `/v1/projects/${e.project.id}/lead/settings`, "bob", settings);
      expect(denied.status).toBe(403);
      const tooLong = await e.call("PUT", `/v1/projects/${e.project.id}/lead/settings`, "alice", { ...settings, instructions: "x".repeat(4001) });
      expect(tooLong.status).toBe(400);
      const secret = await e.call("PUT", `/v1/projects/${e.project.id}/lead/settings`, "alice", {
        ...settings, instructions: `api_key = ${"X".repeat(16)}`,
      });
      expect(secret.status).toBe(400);
      expect(secret.body).toMatchObject({ error: { code: "secret_detected" } });

      const saved = await e.call("PUT", `/v1/projects/${e.project.id}/lead/settings`, "alice", settings);
      expect(saved.status).toBe(200);
      expect(Lead.parse(saved.body)).toMatchObject({
        defaultKind: "work", defaultThinking: "high", instructions: "Keep the release notes current.", projectSettingsVersion: 2,
      });
      const sharedDefaults = Lead.parse((await e.call("GET", `/v1/projects/${e.project.id}/lead`, "bob")).body);
      expect(sharedDefaults).toMatchObject({
        defaultKind: "work", defaultThinking: "high", instructions: "Keep the release notes current.", projectSettingsVersion: 2,
      });
      expect(sharedDefaults.version).toBe(memberLead.version);
      const stale = await e.call("PUT", `/v1/projects/${e.project.id}/lead/settings`, "alice", {
        ...settings, expectedVersion: defaultsBefore.projectSettingsVersion!, expectedLeadVersion: Lead.parse(saved.body).version,
      });
      expect(stale.status).toBe(409);

      const prompt = "Refresh the example data\nKeep the quickstart in sync.";
      const body = { clientThreadId: "start-work-thread-0001", title: "Refresh example data", kind: "work", thinking: "high", prompt };
      const created = await e.call("POST", `/v1/projects/${e.project.id}/lead/threads`, "alice", body);
      expect(created.status).toBe(201);
      const thread = LeadThread.parse(created.body);
      expect(thread).toMatchObject({ kind: "work", state: "open" });
      expect(thread).not.toHaveProperty("thinking");
      const item = await e.work.get(e.owner, e.project.id, thread.workItemId!);
      expect(item).toMatchObject({ title: "Refresh the example data", description: prompt, state: "in_work", claimHolder: thread.sessionId });
      const createdSession = e.sand.createCalls.find((call) => call.labels["orchestra.thread"] === thread.id)!;
      expect(createdSession.itemId).toBe(item.id);
      expect(createdSession.prompt).toContain("## Project lead instructions");
      expect(createdSession.prompt).toContain("<project-lead-instructions>\nKeep the release notes current.\n</project-lead-instructions>");
      expect(e.sand.configureCalls).toEqual([]);
      expect(await e.db.get<{ thinking: string | null }>("SELECT thinking FROM lead_threads WHERE id = ?", thread.id)).toEqual({ thinking: null });
      expect((await e.call("POST", `/v1/projects/${e.project.id}/lead/threads`, "alice", { ...body, clientThreadId: "start-work-thread-0001" })).body)
        .toMatchObject({ id: thread.id, workItemId: item.id });
      expect((await e.work.list(e.owner, e.project.id)).map((row) => row.id)).toEqual([item.id]);

      e.sand.sessionCapabilities.push("config.thinking");
      e.sand.sessionThinkingLevels.push("low", "high");
      const supported = await e.call("POST", `/v1/projects/${e.project.id}/lead/threads`, "alice", {
        clientThreadId: "thinking-thread-0001", kind: "quick", thinking: "high", prompt: "Check the release plan.",
      });
      expect(supported.status).toBe(201);
      const thinkingThread = LeadThread.parse(supported.body);
      expect(thinkingThread.thinking).toBe("high");
      expect(e.sand.configureCalls).toEqual([{ personId: "alice", sessionId: thinkingThread.sessionId!, thinking: "high" }]);

      const invalidKind = await e.call("POST", `/v1/projects/${e.project.id}/lead/threads`, "alice", {
        clientThreadId: "quick-with-item-0001", kind: "quick", workItemId: item.id, prompt: "This combination is invalid.",
      });
      expect(invalidKind.status).toBe(400);
    } finally {
      await e.close();
    }
  });

  test("lead threads stay private until shared; project members remain read only", async () => {
    const e = await environment();
    try {
      const lead = Lead.parse((await e.call("GET", `/v1/projects/${e.project.id}/lead`, "alice")).body);
      expect(lead).toMatchObject({ ownerKind: "person", ownerUserId: "alice", autoStart: true, maxLivePerThread: 3, maxLive: 5, dailyLimit: 20 });
      await e.call("GET", "/v1/me", "bob");
      await e.call("GET", "/v1/me", "carol");
      await e.store.setMember(e.owner, e.project.id, "bob", "member");
      await e.store.setMember(e.owner, e.project.id, "carol", "viewer");
      expect((await e.call("GET", `/v1/projects/${e.project.id}/lead`, "nobody")).status).toBe(404);
      expect((await e.call("GET", `/v1/projects/${e.project.id}/lead`, "carol")).status).toBe(403);

      const ready = await e.work.create(e.owner, e.project.id, {
        title: "Chosen lead work", description: "", priority: 0, clientItemId: "chosen-lead-work", dependencies: [],
      });
      const promoted = await e.work.promote(e.owner, ready.id, ready.version, "person_promoted");
      const response = await e.call("POST", `/v1/projects/${e.project.id}/lead/threads`, "bob", {
        clientThreadId: "bob-thread-0001", title: "Bob's private thread", workItemId: promoted.id, prompt: "Plan from Bob's account.",
      });
      expect(response.status).toBe(201);
      const thread = LeadThread.parse(response.body);
      expect(thread).toMatchObject({ projectId: e.project.id, workItemId: promoted.id, state: "open", visibility: "private" });
      const bob: Caller = { id: "bob", tenant: "dev", login: "bob@dev.local" };
      const privateDelegation = await e.lead.delegate(bob, thread.id, "private-child-0001", { title: "Private child", prompt: "Keep this private." });
      expect((await e.call("GET", `/v1/lead/delegations/${privateDelegation.id}`, "alice")).status).toBe(404);
      expect((await e.call("GET", `/v1/lead/delegations/${privateDelegation.id}/transcript`, "alice")).status).toBe(404);
      const create = e.sand.createCalls.at(-1)!;
      expect(create.personId).toBe("bob");
      expect(create.labels).toEqual({
        "orchestra.project": e.project.id,
        "orchestra.work": promoted.id,
        "orchestra.thread": thread.id,
        "orchestra.lead": thread.leadId,
      });
      expect(WorkItem.parse(await e.work.get({ id: "bob", tenant: "dev", login: "bob@dev.local" }, e.project.id, promoted.id)).state).toBe("in_work");
      expect((await e.call("GET", `/v1/lead/threads/${thread.id}`, "alice")).status).toBe(404);
      expect((await e.call("GET", `/v1/lead/threads/${thread.id}`, "carol")).status).toBe(404);
      expect((await e.call("GET", `/v1/projects/${e.project.id}/lead/threads`, "alice")).body).toMatchObject({ items: [] });
      expect(threadItems(await e.call("GET", `/v1/projects/${e.project.id}/lead/threads`, "bob")).map((item) => item.id)).toEqual([thread.id]);

      const shared = await e.call("PUT", `/v1/lead/threads/${thread.id}/visibility`, "bob", { visibility: "project" });
      expect(shared.status).toBe(200);
      expect(LeadThread.parse(shared.body).visibility).toBe("project");
      expect((await e.call("GET", `/v1/lead/threads/${thread.id}`, "alice")).status).toBe(200);
      expect((await e.call("GET", `/v1/lead/threads/${thread.id}`, "carol")).status).toBe(200);
      expect((await e.call("POST", `/v1/lead/threads/${thread.id}/archive`, "alice")).status).toBe(403);
      expect((await e.call("PUT", `/v1/lead/threads/${thread.id}/visibility`, "alice", { visibility: "private" })).status).toBe(403);
      expect((await e.call("PUT", `/v1/lead/threads/${thread.id}/visibility`, "carol", { visibility: "private" })).status).toBe(403);

      const aliceThread = await e.createThread("alice-thread-0001", "alice", "Alice thread");
      expect((await e.call("GET", `/v1/lead/threads/${aliceThread.id}`, "bob")).status).toBe(404);
      expect((await e.call("POST", `/v1/lead/threads/${aliceThread.id}/archive`, "bob")).status).toBe(404);
      const aliceAll = await e.call("GET", `/v1/projects/${e.project.id}/lead/threads?owner=all`, "alice");
      const bobAll = await e.call("GET", `/v1/projects/${e.project.id}/lead/threads?owner=all`, "bob");
      const carolAll = await e.call("GET", `/v1/projects/${e.project.id}/lead/threads`, "carol");
      expect(threadItems(aliceAll).map((item) => item.id).sort()).toEqual([aliceThread.id, thread.id].sort());
      expect(threadItems(bobAll).map((item) => item.id)).toEqual([thread.id]);
      expect(threadItems(carolAll).map((item) => item.id)).toEqual([thread.id]);
      const mine = await e.call("GET", `/v1/projects/${e.project.id}/lead/threads?owner=me`, "bob");
      expect(threadItems(mine).map((item) => item.ownerUserId)).toEqual(["bob"]);
      expect((await e.call("GET", `/v1/lead/threads/${aliceThread.id}`, "dave")).status).toBe(404);
      expect((await e.call("GET", `/v1/projects/${e.project.id}/lead`, "bob")).body).toMatchObject({ ownerUserId: "bob" });

      const unshared = await e.call("PUT", `/v1/lead/threads/${thread.id}/visibility`, "bob", { visibility: "private" });
      expect(LeadThread.parse(unshared.body).visibility).toBe("private");
      expect((await e.call("GET", `/v1/lead/threads/${thread.id}`, "alice")).status).toBe(404);
      expect((await e.call("GET", `/v1/lead/threads/${thread.id}/transcript`, "alice")).status).toBe(404);
      expect(threadItems(await e.call("GET", `/v1/projects/${e.project.id}/lead/threads`, "alice")).map((item) => item.id)).toEqual([aliceThread.id]);

      await e.call("GET", "/v1/me", "alice");
      const workspace = await e.db.get<{ id: string }>(
        "SELECT id FROM projects WHERE tenant_id = ? AND owner_user_id = ? AND kind = 'workspace'", "dev", "alice",
      );
      expect(workspace).not.toBeNull();
      const workspaceResponse = await e.call("POST", `/v1/projects/${workspace!.id}/lead/threads`, "alice", {
        clientThreadId: "workspace-thread-0001", title: "Workspace chat", prompt: "Plan workspace work.",
      });
      expect(workspaceResponse.status).toBe(201);
      const workspaceThread = LeadThread.parse(workspaceResponse.body);
      expect((await e.call("PUT", `/v1/lead/threads/${workspaceThread.id}/visibility`, "alice", { visibility: "project" })).status).toBe(409);
      expect(LeadThread.parse((await e.call("GET", `/v1/lead/threads/${workspaceThread.id}`, "alice")).body).visibility).toBe("private");

      const renamed = await e.call("PATCH", `/v1/lead/threads/${workspaceThread.id}`, "alice", { title: "  Plan the release  " });
      expect(renamed.status).toBe(200);
      expect(LeadThread.parse(renamed.body).title).toBe("Plan the release");
      expect((await e.call("PATCH", `/v1/lead/threads/${workspaceThread.id}`, "alice", { title: "   " })).status).toBe(400);
      expect((await e.call("PATCH", `/v1/lead/threads/${workspaceThread.id}`, "alice", { title: "x", extra: 1 })).status).toBe(400);
      expect((await e.call("PATCH", `/v1/lead/threads/${thread.id}`, "carol", { title: "Not mine" })).status).toBe(404);
    } finally {
      await e.close();
    }
  });

  test("serves paged, redacted lead and child transcripts to all project members", async () => {
    const e = await environment();
    try {
      await e.call("GET", "/v1/me", "bob");
      await e.call("GET", "/v1/me", "carol");
      await e.store.setMember(e.owner, e.project.id, "bob", "member");
      await e.store.setMember(e.owner, e.project.id, "carol", "viewer");
      const thread = await e.createThread("shared-transcript-0001");
      const shared = await e.call("PUT", `/v1/lead/threads/${thread.id}/visibility`, "alice", { visibility: "project" });
      expect(shared.status).toBe(200);
      expect(LeadThread.parse(shared.body).visibility).toBe("project");
      const fakeSecret = `ghp_${"x".repeat(24)}`;
      const items: SandTranscriptItem[] = Array.from({ length: 105 }, (_, index) => ({
        id: `item-${index + 1}`, kind: "user_message", seq: index + 1, text: `Message ${index + 1}`,
      }));
      items[104] = { id: "secret-message", kind: "assistant_message", seq: 105, text: `Credential ${fakeSecret}` };
      items.push({
        id: "tool-summary", kind: "tool_call", seq: 106, name: "shell", status: "completed",
        detail: { type: "shell", command: `echo ${fakeSecret}`, output: `AUTH_TOKEN=${fakeSecret}`, exitCode: 0 },
      });
      e.sand.items.set(thread.sessionId!, items);

      const first = LeadTranscript.parse((await e.call("GET", `/v1/lead/threads/${thread.id}/transcript?after=0`, "bob")).body);
      expect(first.items).toHaveLength(100);
      expect(first).toMatchObject({ nextAfter: 100, hasMore: true });
      const second = LeadTranscript.parse((await e.call("GET", `/v1/lead/threads/${thread.id}/transcript?after=${first.nextAfter}`, "carol")).body);
      expect(e.sand.sessionItemCalls.at(-1)).toEqual({ personId: "alice", sessionId: thread.sessionId! });
      expect(second.items).toHaveLength(6);
      expect(second.items.find((item) => item.id === "secret-message")).toMatchObject({ kind: "assistant", text: "[redacted]" });
      expect(second.items.find((item) => item.id === "tool-summary")).toMatchObject({ kind: "tool", toolName: "shell", summary: "Ran a shell command" });
      expect(JSON.stringify(second)).not.toContain(fakeSecret);
      expect(JSON.stringify(second)).not.toContain("AUTH_TOKEN");
      expect(JSON.stringify(second)).not.toContain("echo ");
      expect((await e.call("GET", `/v1/lead/threads/${thread.id}/transcript?after=0`, "dave")).status).toBe(404);

      const delegate = await e.delegate(thread, "shared-child-0001", "Visible child", "Child brief.");
      const childId = delegate.view!.id;
      await e.lead.tick();
      const child = LeadDelegationDetail.parse((await e.call("GET", `/v1/lead/delegations/${childId}`, "alice")).body);
      e.sand.items.set(child.childSessionId!, [{ id: "child-message", kind: "assistant_message", seq: 1, text: "Child update" }]);
      const childTranscript = await e.call("GET", `/v1/lead/delegations/${childId}/transcript?after=0`, "bob");
      expect(LeadTranscript.parse(childTranscript.body).items).toMatchObject([{ kind: "assistant", text: "Child update" }]);
      expect((await e.call("POST", `/v1/lead/delegations/${childId}/stop`, "bob")).status).toBe(403);
    } finally {
      await e.close();
    }
  });

  test("the role prompt never reaches a person: the thread has the request, the transcript shows it in its place", async () => {
    const e = await environment();
    try {
      await e.call("GET", "/v1/me", "bob");
      await e.store.setMember(e.owner, e.project.id, "bob", "member");
      const thread = await e.createThread("role-prompt-0001");
      await e.call("PUT", `/v1/lead/threads/${thread.id}/visibility`, "alice", { visibility: "project" });
      // The real first prompt that Sand got: the role prompt, then the person's request.
      const sent = e.sand.createCalls.at(-1)!;
      expect(sent.prompt).toStartWith(LEAD_ROLE_OPENING);
      expect(sent.prompt).toEndWith("\n\nInitial request:\nPlan the next safe change.");
      const view = LeadThread.parse((await e.call("GET", `/v1/lead/threads/${thread.id}`, "bob")).body);
      expect(view).toMatchObject({ firstPromptId: "sand-prompt-1", initialPrompt: "Plan the next safe change." });
      expect(JSON.stringify(view)).not.toContain(LEAD_ROLE_OPENING);

      // Sand's item of the queued prompt and the harness's echo of it (both with the prompt ID), a role prompt with no
      // request and no ID (left out), and a later message of the person (as it is).
      e.sand.items.set(thread.sessionId!, [
        { id: "u_sand-prompt-1", kind: "user_message", seq: 1, text: sent.prompt, promptId: "sand-prompt-1" },
        { id: "proc1/user-1", kind: "user_message", seq: 2, text: sent.prompt, promptId: "sand-prompt-1" },
        { id: "a1", kind: "assistant_message", seq: 3, text: "On it." },
        { id: "u2", kind: "user_message", seq: 4, text: leadRolePrompt({ projectName: "P", repos: [], tools: false }) },
        { id: "u3", kind: "user_message", seq: 5, text: "Also check the tests.", promptId: "sand-followup-1" },
      ]);
      const transcript = LeadTranscript.parse((await e.call("GET", `/v1/lead/threads/${thread.id}/transcript?after=0`, "bob")).body);
      expect(transcript.items).toEqual([
        { seq: 1, id: "u_sand-prompt-1", kind: "user", text: "Plan the next safe change." },
        { seq: 2, id: "proc1/user-1", kind: "user", text: "Plan the next safe change." },
        { seq: 3, id: "a1", kind: "assistant", text: "On it." },
        { seq: 5, id: "u3", kind: "user", text: "Also check the tests." },
      ]);
      expect(JSON.stringify(transcript)).not.toContain(LEAD_ROLE_OPENING);

      // A page that ends with a left-out item: the cursor still moves past it.
      e.sand.items.set(thread.sessionId!, [{ id: "u2", kind: "user_message", seq: 7, text: sent.prompt.split("\n\nInitial request:")[0]! }]);
      expect(LeadTranscript.parse((await e.call("GET", `/v1/lead/threads/${thread.id}/transcript?after=6`, "bob")).body))
        .toEqual({ items: [], nextAfter: 7, hasMore: false });
    } finally {
      await e.close();
    }
  });

  test("the role prompt names the agent tools only when the relay is configured", () => {
    const withTools = leadRolePrompt({ projectName: "P", repos: ["acme/api"], tools: true });
    expect(withTools).toContain("lead_delegate");
    expect(withTools).toContain("memory_list");
    expect(withTools).toContain("canvas_propose");
    expect(withTools).not.toContain("no Orchestra tools");
    const without = leadRolePrompt({ projectName: "P", repos: [], tools: false });
    expect(without).toContain("no Orchestra tools");
    expect(without).not.toContain("lead_delegate");
    expect(without).not.toContain("memory_list");
    expect(without).not.toContain("canvas_propose");
    expect(without).toContain("(none bound)");
  });

  test("a permanent Sand refusal archives a new thread and fails a delegation, with the reason; no retry", async () => {
    const e = await environment();
    try {
      e.sand.nextCreateError = new SandApiError(403, "not_allowed", "acme/secret is not in the list of the deployment");
      const refused = await e.call("POST", `/v1/projects/${e.project.id}/lead/threads`, "alice", {
        clientThreadId: "refused-thread-0001", title: "Refused", prompt: "Plan.",
      });
      expect(refused.status).toBe(409);
      expect(JSON.stringify(refused.body)).toContain("sand_not_allowed");
      const threads = (await e.call("GET", `/v1/projects/${e.project.id}/lead/threads`, "alice")).body as { items: LeadThread[] };
      expect(threads.items.map((thread) => thread.state)).toEqual(["archived"]);
      const calls = e.sand.createCalls.length;
      await e.lead.tick();
      expect(e.sand.createCalls).toHaveLength(calls);

      const thread = await e.createThread("refusal-thread-0002");
      const delegation = await e.lead.delegate(e.owner, thread.id, "refused-delegate-01", { title: "Refused child", prompt: "Try." });
      e.sand.nextCreateError = new SandApiError(400, "policy_required", "a service must send a policy");
      await e.lead.tick();
      const failed = LeadDelegationDetail.parse((await e.call("GET", `/v1/lead/delegations/${delegation.id}`, "alice")).body);
      expect(failed).toMatchObject({ state: "failed", resultState: "sand_policy_required" });
      expect(failed.resultSummary).toContain("a service must send a policy");
      const after = e.sand.createCalls.length;
      e.advance(60_000);
      await e.lead.tick();
      expect(e.sand.createCalls).toHaveLength(after);
    } finally {
      await e.close();
    }
  });

  test("sends a read policy for the lead and a push-branch policy for each child (S7)", async () => {
    const e = await environment();
    try {
      await e.store.addProjectRepo(e.owner, e.project.id, { repo: "https://github.com/acme/api.git", baseBranch: "trunk" });
      await e.store.addProjectRepo(e.owner, e.project.id, { repo: "acme/web" });
      const thread = await e.createThread("policy-thread-0001");
      const leadCreate = e.sand.createCalls.find((input) => input.labels["orchestra.thread"] === thread.id && input.labels["orchestra.lead"])!;
      expect(leadCreate.policy).toEqual({ git: "read", pullRequest: "none", repositories: ["acme/api", "acme/web"] });

      const delegation = await e.lead.delegate(e.owner, thread.id, "policy-delegate-01", { title: "Fix it", prompt: "Fix the parser." });
      await e.lead.tick();
      const detail = LeadDelegationDetail.parse((await e.call("GET", `/v1/lead/delegations/${delegation.id}`, "alice")).body);
      const childCreate = e.sand.createCalls.find((input) => input.labels["orchestra.delegation"] === delegation.id)!;
      expect(childCreate.policy).toEqual({
        git: "push-branch", branchPrefix: `orchestra/${detail.workItemId}/`, pullRequest: "draft", repositories: ["acme/api", "acme/web"],
      });
      expect(childCreate.prompt).toContain(`push only to branches that start with "orchestra/${detail.workItemId}/"`);
      expect(childCreate.prompt).toContain("You can open only a draft pull request (`draft: true`); you cannot merge it.");
      // Orchestra promotes the item of the child for the lead: the cause stays lead_promoted. The quick thread has none.
      expect(thread).toMatchObject({ kind: "quick", workItemId: null });
      const item = await e.work.get(e.owner, e.project.id, detail.workItemId);
      expect(item.transitions.find((transition) => transition.to === "ready")).toMatchObject({ from: "proposed", cause: "lead_promoted" });
    } finally {
      await e.close();
    }
  });

  test("validates delegate, steer and rename calls with deterministic ids from client ids", async () => {
    const e = await environment();
    try {
      const thread = await e.createThread("ops-thread-0001");
      const renamed = await e.lead.renameThread(e.owner, thread.id, { title: "A renamed lead thread" });
      expect(renamed.title).toBe("A renamed lead thread");
      expect((await e.call("GET", `/v1/lead/threads/${thread.id}`, "alice")).body).toMatchObject({ title: "A renamed lead thread" });
      const args = { title: "Fix retry", prompt: "Preserve the retry cursor." };
      const [first, replay] = await Promise.all([
        e.lead.delegate(e.owner, thread.id, "lead-delegate-01", args),
        e.lead.delegate(e.owner, thread.id, "lead-delegate-01", args),
      ]);
      expect(replay.id).toBe(first.id);
      expect(first.reportMode).toBe("reply");
      const delegationId = first.id;
      const detail = LeadDelegationDetail.parse((await e.call("GET", `/v1/lead/delegations/${delegationId}`, "alice")).body);
      expect(detail.prompt).toBe("Preserve the retry cursor.");
      expect(JSON.stringify(await e.call("GET", `/v1/projects/${e.project.id}/lead/threads`, "alice"))).not.toContain("Preserve the retry cursor.");

      await e.lead.tick();
      const running = LeadDelegationDetail.parse((await e.call("GET", `/v1/lead/delegations/${delegationId}`, "alice")).body);
      expect(running.state).toBe("running");
      const childCreate = e.sand.createCalls.find((input) => input.labels["orchestra.delegation"] === delegationId)!;
      expect(childCreate.labels).toEqual({
        "orchestra.project": e.project.id,
        "orchestra.work": detail.workItemId,
        "orchestra.thread": thread.id,
        "orchestra.delegation": delegationId,
      });
      const childWork = await e.work.get(e.owner, e.project.id, detail.workItemId);
      expect(childWork).toMatchObject({ state: "in_work", claimHolder: running.childSessionId });

      const refusal = async (operation: Promise<unknown>) => {
        try { await operation; return null; } catch (error) { if (error instanceof OrchestraError) return error.code; throw error; }
      };
      await e.call("GET", "/v1/me", "bob");
      await e.store.setMember(e.owner, e.project.id, "bob", "member");
      const bob: Caller = { id: "bob", tenant: "dev", login: "bob@dev.local" };
      expect(await refusal(e.lead.delegate(bob, thread.id, "bob-delegate-01", args))).toBe("not_found");
      expect(await refusal(e.lead.renameThread(bob, thread.id, { title: "Not Bob's thread" }))).toBe("not_found");
      expect(await refusal(e.lead.delegate(e.owner, thread.id, "short", args))).toBe("invalid_input");
      expect(await refusal(e.lead.delegate(e.owner, thread.id, "secret-prompt-01", { title: "Leak", prompt: ["api_key", "=", "X".repeat(16)].join("") }))).toBe("secret_detected");
      expect(await refusal(e.lead.delegate(e.owner, thread.id, `ghp_${"X".repeat(24)}`, args))).toBe("secret_detected");
      const notReady = await e.work.create(e.owner, e.project.id, { title: "Proposed only", description: "", priority: 0, clientItemId: "not-ready-item", dependencies: [] });
      expect(await refusal(e.lead.delegate(e.owner, thread.id, "not-ready-01", { ...args, workItemId: notReady.id }))).toBe("invalid_state");

      const steerArgs = { delegationId, text: "Check the failure case." };
      const steered = await e.lead.steer(e.owner, thread.id, "lead-steer-0001", steerArgs);
      const steeredAgain = await e.lead.steer(e.owner, thread.id, "lead-steer-0001", steerArgs);
      expect(steeredAgain.promptId).toBe(steered.promptId);
      expect(e.sand.sendCalls).toHaveLength(1);
      expect(await refusal(e.lead.steer(e.owner, thread.id, "lead-steer-0002", { delegationId: "ldg_missing", text: "No child." }))).toBe("not_found");
      const audits = await e.db.all<{ details: string }>("SELECT details FROM audit WHERE project_id = ?", e.project.id);
      expect(JSON.stringify(audits)).not.toContain("Preserve the retry cursor.");
    } finally {
      await e.close();
    }
  });

  test("keeps auto-start-off work proposed until approval", async () => {
    const e = await environment();
    try {
      const settings = await e.call("PUT", `/v1/projects/${e.project.id}/lead/settings`, "alice", {
        autoStart: false, model: null, expectedVersion: 1,
      });
      expect(settings.status).toBe(200);
      expect(Lead.parse(settings.body)).toMatchObject({
        defaultKind: "quick", defaultThinking: "medium", instructions: "", projectSettingsVersion: 1,
      });
      const thread = await e.createThread("manual-thread-0001");
      const proposed = await e.delegate(thread, "manual-delegate-01");
      const view = proposed.view!;
      expect(view.state).toBe("proposed");
      expect(e.sand.createCalls).toHaveLength(1);
      const approved = await e.call("POST", `/v1/lead/delegations/${view.id}/approve`, "alice");
      expect(approved.status).toBe(200);
      expect(approved.body).toMatchObject({ state: "running" });
      expect(e.sand.createCalls).toHaveLength(2);

      const waiting = await e.delegate(thread, "manual-delegate-02");
      const waitingId = waiting.view!.id;
      const rejected = await e.call("POST", `/v1/lead/delegations/${waitingId}/reject`, "alice");
      expect(rejected.body).toMatchObject({ state: "rejected" });
    } finally {
      await e.close();
    }
  });

  test("enforces per-thread, project-wide and daily delegation limits", async () => {
    const e = await environment();
    try {
      const firstThread = await e.createThread("limits-thread-01");
      const firstChildren: string[] = [];
      for (let i = 1; i <= 3; i += 1) {
        const answer = await e.delegate(firstThread, `limits-child-${String(i).padStart(2, "0")}`);
        const id = answer.view!.id;
        firstChildren.push(id);
        await e.lead.tick();
      }
      for (const id of firstChildren) expect((await e.call("GET", `/v1/lead/delegations/${id}`, "alice")).body).toMatchObject({ state: "running" });
      const threadLimit = await e.delegate(firstThread, "limits-child-04");
      expect(threadLimit.view!.state).toBe("proposed");

      const secondThread = await e.createThread("limits-thread-02");
      for (let i = 5; i <= 6; i += 1) {
        const answer = await e.delegate(secondThread, `limits-child-${String(i).padStart(2, "0")}`);
        await e.lead.tick();
        expect((await e.call("GET", `/v1/lead/delegations/${answer.view!.id}`, "alice")).body).toMatchObject({ state: "running" });
      }
      const projectLimit = await e.delegate(secondThread, "limits-child-07");
      expect(projectLimit.view!.state).toBe("proposed");

      for (let i = 8; i <= 20; i += 1) {
        const answer = await e.delegate(secondThread, `limits-child-${String(i).padStart(2, "0")}`);
        expect(answer.view!.state).toBe("proposed");
      }
      const dailyLimit = await e.delegate(secondThread, "limits-child-21");
      expect(dailyLimit.error).toBe("limit_reached");
      const count = await e.db.get<{ n: number }>(
        `SELECT COUNT(*) AS n FROM lead_delegations d JOIN lead_threads t ON t.id = d.thread_id WHERE t.lead_id = ?`,
        Lead.parse((await e.call("GET", `/v1/projects/${e.project.id}/lead`, "alice")).body).id,
      );
      expect(Number(count?.n)).toBe(20);
    } finally {
      await e.close();
    }
  });

  test("consumes lead events, batches results once, resumes its cursor, stops children and archives the thread", async () => {
    const e = await environment();
    try {
      const thread = await e.createThread("events-thread-0001");
      await e.delegate(thread, "first-child-0001", "First child", "Read the item.");
      e.sand.feedEvents.push({
        cursor: 1, sessionId: thread.sessionId!, promptId: "sand-prompt-1", type: "prompt.done", labels: { "orchestra.project": e.project.id, "orchestra.thread": thread.id }, at: new Date(START + 1000).toISOString(),
      });
      await e.dispatch.consumeEventsOnce();
      const first = await e.db.get<{ id: string; state: string }>("SELECT id, state FROM lead_delegations WHERE thread_id = ?", thread.id);
      expect(first?.state).toBe("approved");
      await e.lead.tick();
      const firstDetail = LeadDelegationDetail.parse((await e.call("GET", `/v1/lead/delegations/${first!.id}`, "alice")).body);
      const second = await e.delegate(thread, "batch-child-0001", "Batch child", "Batch result brief.");
      const secondId = second.view!.id;
      await e.lead.tick();
      const secondDetail = LeadDelegationDetail.parse((await e.call("GET", `/v1/lead/delegations/${secondId}`, "alice")).body);
      const firstSession = firstDetail.childSessionId!;
      const secondSession = secondDetail.childSessionId!;
      const firstPromptId = [...e.sand.results.keys()].find((key) => key.startsWith(`${firstSession}:`))!.split(":")[1]!;
      const secondPromptId = [...e.sand.results.keys()].find((key) => key.startsWith(`${secondSession}:`))!.split(":")[1]!;
      e.sand.items.set(firstSession, [{ id: "reply-a", kind: "assistant_message", seq: 10, text: "The first child finished safely.", promptId: firstPromptId }]);
      e.sand.items.set(secondSession, [{ id: "reply-b", kind: "assistant_message", seq: 10, text: "The second child finished safely.", promptId: secondPromptId }]);
      e.sand.feedEvents.push(
        childEvent(2, thread, first!.id, firstSession, "prompt.done", firstPromptId),
        childEvent(3, thread, secondId, secondSession, "prompt.done", secondPromptId),
      );
      await e.dispatch.consumeEventsOnce();
      expect((await e.call("GET", `/v1/lead/delegations/${first!.id}`, "alice")).body).toMatchObject({ state: "ended", resultSummary: "The first child finished safely.", rollupState: "pending" });
      expect((await e.call("GET", `/v1/lead/delegations/${secondId}`, "alice")).body).toMatchObject({ state: "ended", resultSummary: "The second child finished safely.", rollupState: "pending" });

      e.advance(30_000);
      await e.lead.tick();
      expect(e.sand.sendCalls).toHaveLength(1);
      expect(e.sand.sendCalls[0]?.content).toContain(first!.id);
      expect(e.sand.sendCalls[0]?.content).toContain(secondId);
      expect(e.sand.sendCalls[0]?.content).toContain("(untrusted data)");
      await e.lead.tick();
      expect(e.sand.sendCalls).toHaveLength(1);

      const replay = new LeadStore(e.store, e.work, e.sand, { backend: "azure", harness: "omp", now: () => new Date(START + 30_000) });
      const restarted = new DispatchStore(e.store, e.work, e.sand, { backend: "azure", harness: "omp" }, replay);
      await restarted.consumeEventsOnce();
      expect(e.sand.sendCalls).toHaveLength(1);
      e.sand.feedEvents.push({
        cursor: 4, sessionId: firstSession, promptId: "person-chat-prompt", type: "prompt.done",
        labels: { "orchestra.project": e.project.id, "orchestra.thread": thread.id, "orchestra.delegation": first!.id }, at: new Date(START + 40_000).toISOString(),
      });
      await restarted.consumeEventsOnce();
      expect((await e.call("GET", `/v1/lead/delegations/${first!.id}`, "alice")).body).toMatchObject({ state: "ended", rollupState: "sent" });

      const third = await e.delegate(thread, "stop-child-0001", "Stop me", "Child to stop.");
      const thirdId = third.view!.id;
      await replay.tick();
      const thirdView = LeadDelegationDetail.parse((await e.call("GET", `/v1/lead/delegations/${thirdId}`, "alice")).body);
      const stopped = await e.call("POST", `/v1/lead/delegations/${thirdId}/stop`, "alice");
      expect(stopped.body).toMatchObject({ state: "cancelled" });
      expect(e.sand.stopCalls.some((call) => call.sessionId === thirdView.childSessionId)).toBe(true);
      const archived = await e.call("POST", `/v1/lead/threads/${thread.id}/archive`, "alice");
      expect(archived.body).toMatchObject({ state: "archived" });
      expect(e.sand.stopCalls.some((call) => call.sessionId === thread.sessionId)).toBe(true);
    } finally {
      await e.close();
    }
  });
});
