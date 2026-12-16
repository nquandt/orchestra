/** Shared set-up of capabilities.test.ts and mcp.test.ts: a fake Sand, the stores, and a local key set for relay tokens. */
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT, type JWTPayload } from "jose";
import { DevAuth, SAND_RELAY_ROLE, SandRelayAuth } from "../src/auth.ts";
import { createApp } from "../src/app.ts";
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
import { OrchestraStore, type Caller } from "../src/store.ts";
import { WorkStore } from "../src/work.ts";

export const START = Date.parse("2026-11-29T12:00:00.000Z");
export const TENANT = "11111111-1111-1111-1111-111111111111";
export const SAND_APP = "22222222-2222-2222-2222-222222222222";
export const RELAY_AUDIENCE = "api://33333333-3333-3333-3333-333333333333";

export class FakeSand implements SandApi {
  readonly created: { input: CreateSandSessionInput; sessionId: string }[] = [];
  readonly feedEvents: ServiceEvent[] = [];
  private readonly creates = new Map<string, { sessionId: string; promptId: string }>();
  private readonly prompts = new Map<string, SandPromptState>();
  private sent = 0;

  async createSession(input: CreateSandSessionInput): Promise<{ sessionId: string; promptId: string }> {
    const existing = this.creates.get(input.clientRequestId);
    if (existing) return existing;
    const number = this.creates.size + 1;
    const made = { sessionId: `sand-session-${number}`, promptId: `sand-prompt-${number}` };
    this.creates.set(input.clientRequestId, made);
    this.created.push({ input: structuredClone(input), sessionId: made.sessionId });
    this.prompts.set(`${made.sessionId}:${made.promptId}`, { status: "running", sessionStatus: "running", error: null });
    return made;
  }
  async getSessionState(): Promise<SandSessionState> {
    return { status: "running" };
  }
  async waitPrompt(_personId: string, sessionId: string, promptId: string): Promise<SandPromptState> {
    return structuredClone(this.prompts.get(`${sessionId}:${promptId}`) ?? { status: "running", sessionStatus: "running", error: null });
  }
  async stopSession(): Promise<void> {}
  async sessionItems(): Promise<SandTranscriptItem[]> {
    return [];
  }
  /** The follow-up prompts, one for each client request id (a retry is the same prompt). */
  readonly sentPrompts: { sessionId: string; clientRequestId: string; content: string; promptId: string }[] = [];
  async sendPrompt(_personId: string, sessionId: string, clientRequestId = "", content = ""): Promise<string> {
    const earlier = this.sentPrompts.find((prompt) => prompt.clientRequestId === clientRequestId && clientRequestId !== "");
    if (earlier) return earlier.promptId;
    const promptId = `sand-followup-${++this.sent}`;
    this.sentPrompts.push({ sessionId, clientRequestId, content, promptId });
    this.prompts.set(`${sessionId}:${promptId}`, { status: "running", sessionStatus: "running", error: null });
    return promptId;
  }
  async events(after: number): Promise<SandEventPage> {
    const events = this.feedEvents.filter((event) => event.cursor > after).sort((a, b) => a.cursor - b.cursor);
    return { events: structuredClone(events), cursor: events.at(-1)?.cursor ?? after, more: false };
  }
  async checkRepo(_personId: string, repo: string): Promise<RepositoryCheck> {
    return { repo, host: null, login: "ok", reachable: true, defaultBranch: "main" };
  }
  async listRepositories(): Promise<RepositoryList> {
    return { host: null, login: "ok", repositories: [] };
  }
  /** The Sand session and labels of the last create call whose labels have this key. */
  sessionWith(label: string, value: string): { sessionId: string; labels: Record<string, string> } {
    const found = this.created.findLast((entry) => entry.input.labels[label] === value);
    if (!found) throw new Error(`no fake Sand session with ${label}=${value}`);
    return { sessionId: found.sessionId, labels: found.input.labels };
  }
  emit(sessionId: string, labels: Record<string, string>, type: ServiceEvent["type"], status?: string): void {
    const cursor = (this.feedEvents.at(-1)?.cursor ?? 0) + 1;
    this.feedEvents.push({ cursor, sessionId, type, labels, at: new Date(START + cursor * 1000).toISOString(), ...(status ? { status } : {}) });
  }
}

export async function relayKeys() {
  const { publicKey, privateKey } = await generateKeyPair("RS256");
  const jwk = { ...(await exportJWK(publicKey)), kid: "relay-test", alg: "RS256" };
  const keys = createLocalJWKSet({ keys: [jwk] });
  const sign = (claims: JWTPayload = {}, options: { audience?: string; issuer?: string } = {}) =>
    new SignJWT({ tid: TENANT, azp: SAND_APP, idtyp: "app", roles: [SAND_RELAY_ROLE], oid: "sand-mi", ...claims })
      .setProtectedHeader({ alg: "RS256", kid: "relay-test" })
      .setIssuer(options.issuer ?? `https://login.microsoftonline.com/${TENANT}/v2.0`)
      .setAudience(options.audience ?? RELAY_AUDIENCE)
      .setIssuedAt()
      .setExpirationTime("1h")
      .sign(privateKey);
  return { keys, sign };
}

export interface McpReply {
  status: number;
  body: any;
}

export async function environment(options: { relay?: boolean } = {}) {
  let clock = START;
  const now = () => new Date(clock);
  const db = openTestDb();
  await migrate(db);
  const store = new OrchestraStore(db, { now });
  const work = new WorkStore(db, { now });
  const owner: Caller = { id: "alice", tenant: "dev", login: "alice@dev.local" };
  const sand = new FakeSand();
  const lead = new LeadStore(store, work, sand, { backend: "azure", harness: "omp", now });
  const dispatch = new DispatchStore(store, work, sand, { backend: "azure", harness: "omp", now }, lead);
  const { keys, sign } = await relayKeys();
  const allowed = new Set(["alice", "bob"]);
  const relayAuth = new SandRelayAuth({ tenantId: TENANT, audience: RELAY_AUDIENCE, callerAppId: SAND_APP }, allowed, keys);
  const handle = createApp({
    store, work, dispatch, lead, sand, auth: new DevAuth(), webConfig: { mode: "dev" },
    relay: options.relay === false ? null : { auth: relayAuth, now },
  });
  const call = async (method: string, path: string, who: string, body?: unknown): Promise<McpReply> => {
    const response = await handle(new Request(`http://localhost${path}`, {
      method,
      headers: { authorization: `Bearer dev:${who}`, ...(body === undefined ? {} : { "content-type": "application/json" }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    }));
    return { status: response.status, body: await response.json().catch(() => null) };
  };
  await call("GET", "/v1/me", "alice");
  const { project } = await store.createProject(owner, { name: "Agent tools", clientProjectId: "agent-tools" });
  const token = await sign();

  /** One MCP request through the relay, as Sand sends it. */
  const mcp = async (
    session: { sessionId: string; labels: Record<string, string> },
    message: unknown,
    headers: { token?: string; user?: string; session?: string; labels?: string | null; method?: string } = {},
  ): Promise<McpReply> => {
    const h: Record<string, string> = {
      authorization: `Bearer ${headers.token ?? token}`,
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "x-sand-user": headers.user ?? "alice",
      "x-sand-session": headers.session ?? session.sessionId,
      "x-sand-sandbox": "sandbox-1",
      "x-sand-request-id": crypto.randomUUID(),
    };
    const labels = headers.labels === undefined ? JSON.stringify(session.labels) : headers.labels;
    if (labels !== null) h["x-sand-labels"] = labels;
    const method = headers.method ?? "POST";
    const response = await handle(new Request("http://localhost/sand-relay/mcp", {
      method, headers: h, body: method === "POST" ? JSON.stringify(message) : undefined,
    }));
    const text = await response.text();
    return { status: response.status, body: text ? JSON.parse(text) : null };
  };
  let nextId = 1;
  const tool = (session: { sessionId: string; labels: Record<string, string> }, name: string, args: unknown, headers = {}) =>
    mcp(session, { jsonrpc: "2.0", id: nextId++, method: "tools/call", params: { name, arguments: args } }, headers);

  const readyItem = async (clientItemId: string) => {
    const item = await work.create(owner, project.id, { title: `Item ${clientItemId}`, description: "", priority: 0, clientItemId, dependencies: [] });
    return work.promote(owner, item.id, item.version, "person_promoted");
  };
  /** A work thread about a new ready item (its lead session claims the item), or a quick thread with no work item. */
  async function createThread(clientThreadId: string, kind?: "work"): Promise<{ thread: { id: string; sessionId: string; workItemId: string }; session: ReturnType<typeof sand.sessionWith> }>;
  async function createThread(clientThreadId: string, kind: "quick"): Promise<{ thread: { id: string; sessionId: string; workItemId: null }; session: ReturnType<typeof sand.sessionWith> }>;
  async function createThread(clientThreadId: string, kind: "work" | "quick" = "work") {
    const workItemId = kind === "work" ? (await readyItem(`thread-item:${clientThreadId}`)).id : undefined;
    const reply = await call("POST", `/v1/projects/${project.id}/lead/threads`, "alice", {
      clientThreadId, title: "Plan", prompt: "Plan the next safe change.", ...(workItemId ? { workItemId } : {}),
    });
    if (reply.status !== 201) throw new Error(`thread create failed: ${JSON.stringify(reply.body)}`);
    return { thread: reply.body, session: sand.sessionWith("orchestra.thread", reply.body.id) };
  }

  return {
    db, store, work, owner, project, sand, lead, dispatch, call, mcp, tool, sign, token, allowed, now,
    createThread, readyItem,
    advance: (ms: number) => { clock += ms; },
    close: () => db.close(),
  };
}
