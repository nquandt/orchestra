// The team agent of a project: the Agent Plane client and `GET/PUT/DELETE /v1/projects/{id}/agent`.
import { describe, expect, test } from "bun:test";
import { createApp } from "../src/app.ts";
import { HttpAgentPlaneApi, type AgentPlaneApi, type ProjectAgentDefinition } from "../src/agentplane.ts";
import { DevAuth } from "../src/auth.ts";
import { ProjectAgentStore } from "../src/project-agents.ts";
import { migrate } from "../src/schema.ts";
import { OrchestraStore } from "../src/store.ts";
import { openTestDb } from "./test-db.ts";

const SUPPLY: ProjectAgentDefinition = {
  id: "supply-chain", displayName: "Supply chain team", description: "Plans and builds for the supply chain team.", team: "supply",
  lead: { id: "planner", instructions: "Plan. ".repeat(100) },
  worker: { id: "builder", instructions: "Build." },
  instructions: null,
  mcp: { servers: { ado: { gateway: "ado", tools: ["wit_*"] } } },
};

describe("the Agent Plane client", () => {
  function fakeAgentPlane(options: { features?: string[]; agents?: unknown; status?: number }) {
    const calls: { url: string; authorization: string | null }[] = [];
    let clock = 0;
    const api = new HttpAgentPlaneApi({
      baseUrl: "https://agentplane.test/",
      tokenProvider: { getToken: async () => "app-token" },
      now: () => clock,
      fetch: async (url, init) => {
        calls.push({ url, authorization: new Headers(init.headers).get("authorization") });
        if (url.endsWith("/v1/version")) return Response.json({ version: "0.17.0", api: 1, features: options.features ?? [] });
        if (options.status && options.status !== 200) return Response.json({ error: { code: "not_found", message: "off" } }, { status: options.status });
        return Response.json({ items: options.agents ?? [] });
      },
    });
    return { api, calls, advance: (ms: number) => { clock += ms; } };
  }

  test("without the orchestra.projects feature it is not connected, and it asks for no agents", async () => {
    const { api, calls } = fakeAgentPlane({ features: [] });
    expect(await api.projectAgents("stock")).toBeNull();
    expect(calls.map((call) => call.url)).toEqual(["https://agentplane.test/v1/version"]);
  });

  test("reads the agents of a key with the app token, keeps them 5 minutes, and drops a malformed entry", async () => {
    const { api, calls, advance } = fakeAgentPlane({
      features: ["orchestra.projects"],
      agents: [
        { ...SUPPLY, mcp: { servers: { ado: { gateway: "ado", tools: ["wit_*"] }, bad: { gateway: 3 } } } },
        { displayName: "no id" },
        { id: "plain", lead: null, worker: null, instructions: "Help.", mcp: null },
      ],
    });
    const agents = await api.projectAgents("stock");
    expect(agents).toEqual([
      SUPPLY,
      { id: "plain", displayName: "plain", description: "", team: "", lead: null, worker: null, instructions: "Help.", mcp: null },
    ]);
    expect(calls.map((call) => [call.url, call.authorization])).toEqual([
      ["https://agentplane.test/v1/version", "Bearer app-token"],
      ["https://agentplane.test/v1/services/orchestra/projects/stock/agents", "Bearer app-token"],
    ]);
    advance(4 * 60_000);
    await api.projectAgents("stock");
    expect(calls).toHaveLength(2);
    advance(60_000);
    await api.projectAgents("stock");
    expect(calls).toHaveLength(4);
  });

  test("a 404 (no Orchestra app ID in Agent Plane) is not connected, and it asks again after 30 seconds", async () => {
    const { api, calls, advance } = fakeAgentPlane({ features: ["orchestra.projects"], status: 404 });
    expect(await api.projectAgents("stock")).toBeNull();
    advance(29_000);
    expect(await api.projectAgents("stock")).toBeNull();
    expect(calls).toHaveLength(2);
    advance(1_000);
    await api.projectAgents("stock");
    expect(calls).toHaveLength(3);
  });
});

async function app(agentPlane: AgentPlaneApi | null) {
  const db = openTestDb();
  await migrate(db);
  const store = new OrchestraStore(db);
  const projectAgents = new ProjectAgentStore(db, agentPlane, () => new Date("2026-12-17T12:00:00Z"));
  const handle = createApp({ store, auth: new DevAuth(), webConfig: { mode: "dev" }, projectAgents });
  const call = async (method: string, path: string, who: string, body?: unknown) => {
    const response = await handle(new Request(`http://localhost${path}`, {
      method,
      headers: { authorization: `Bearer dev:${who}`, ...(body === undefined ? {} : { "content-type": "application/json" }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    }));
    const text = await response.text();
    return { status: response.status, body: text ? JSON.parse(text) : null };
  };
  return { call, db, projectAgents };
}

describe("the agent of a project over HTTP", () => {
  const agentPlane: AgentPlaneApi = { projectAgents: async (key) => (key === "stock" ? [SUPPLY] : []) };

  test("an owner picks an agent that names the project key; members and viewers read it; the audit has both changes", async () => {
    const { call, db } = await app(agentPlane);
    const project = (await call("POST", "/v1/projects", "alice", { name: "Stock", key: "stock" })).body;
    expect(await call("PUT", `/v1/projects/${project.id}/members/bob`, "alice", { role: "member" })).toMatchObject({ status: 200 });
    expect(await call("PUT", `/v1/projects/${project.id}/members/carol`, "alice", { role: "viewer" })).toMatchObject({ status: 200 });

    const empty = await call("GET", `/v1/projects/${project.id}/agent`, "carol");
    expect(empty.status).toBe(200);
    expect(empty.body).toMatchObject({ key: "stock", connected: true, agentId: null, current: null });
    expect(empty.body.available).toEqual([{
      id: "supply-chain", displayName: "Supply chain team", description: "Plans and builds for the supply chain team.", team: "supply",
      lead: "planner", worker: "builder", instructionsPreview: `${"Plan. ".repeat(100).trim().slice(0, 279)}…`,
      mcp: [{ name: "ado", tools: ["wit_*"] }],
    }]);

    expect(await call("PUT", `/v1/projects/${project.id}/agent`, "bob", { agentId: "supply-chain" }))
      .toMatchObject({ status: 403, body: { error: { code: "forbidden" } } });
    expect(await call("PUT", `/v1/projects/${project.id}/agent`, "alice", { agentId: "someone-else" }))
      .toMatchObject({ status: 400, body: { error: { code: "invalid_input" } } });
    expect(await call("PUT", `/v1/projects/${project.id}/agent`, "alice", { agentId: "supply-chain", extra: 1 }))
      .toMatchObject({ status: 400 });
    const chosen = await call("PUT", `/v1/projects/${project.id}/agent`, "alice", { agentId: "supply-chain" });
    expect(chosen).toMatchObject({ status: 200, body: { agentId: "supply-chain", current: { id: "supply-chain" } } });
    expect((await call("GET", `/v1/projects/${project.id}/agent`, "bob")).body).toMatchObject({ agentId: "supply-chain" });

    expect(await call("DELETE", `/v1/projects/${project.id}/agent`, "bob")).toMatchObject({ status: 403 });
    expect(await call("DELETE", `/v1/projects/${project.id}/agent`, "alice")).toMatchObject({ status: 200, body: { agentId: null } });
    expect(await call("DELETE", `/v1/projects/${project.id}/agent`, "alice")).toMatchObject({ status: 200, body: { agentId: null } });
    expect(await db.all("SELECT action, target FROM audit WHERE action LIKE 'project_agent.%' ORDER BY at, action DESC"))
      .toEqual([{ action: "project_agent.set", target: "supply-chain" }, { action: "project_agent.removed", target: "supply-chain" }]);

    // A person outside the project sees no project.
    expect(await call("GET", `/v1/projects/${project.id}/agent`, "dave")).toMatchObject({ status: 404 });
  });

  test("a workspace has no agent, and with no Agent Plane the project is not connected", async () => {
    const connected = await app(agentPlane);
    await connected.call("GET", "/v1/me", "alice");
    const workspace = (await connected.call("GET", "/v1/projects", "alice")).body.items.find((p: { kind: string }) => p.kind === "workspace");
    expect(await connected.call("GET", `/v1/projects/${workspace.id}/agent`, "alice"))
      .toMatchObject({ status: 200, body: { key: null, connected: false, available: [] } });
    expect(await connected.call("PUT", `/v1/projects/${workspace.id}/agent`, "alice", { agentId: "supply-chain" }))
      .toMatchObject({ status: 409, body: { error: { code: "invalid_state" } } });

    const off = await app(null);
    const project = (await off.call("POST", "/v1/projects", "alice", { name: "Stock", key: "stock" })).body;
    expect(await off.call("GET", `/v1/projects/${project.id}/agent`, "alice"))
      .toMatchObject({ status: 200, body: { key: "stock", connected: false, agentId: null, available: [] } });
    expect(await off.call("PUT", `/v1/projects/${project.id}/agent`, "alice", { agentId: "supply-chain" }))
      .toMatchObject({ status: 503, body: { error: { code: "unavailable" } } });
  });

  test("the chosen agent stays when the registry stops naming the project, but it is not current", async () => {
    let agents: ProjectAgentDefinition[] = [SUPPLY];
    const { call } = await app({ projectAgents: async () => agents });
    const project = (await call("POST", "/v1/projects", "alice", { name: "Stock", key: "stock" })).body;
    await call("PUT", `/v1/projects/${project.id}/agent`, "alice", { agentId: "supply-chain" });
    agents = [];
    expect((await call("GET", `/v1/projects/${project.id}/agent`, "alice")).body)
      .toMatchObject({ connected: true, agentId: "supply-chain", current: null, available: [] });
  });
});

describe("the session layer", () => {
  test("instructions over the Sand limit are cut to 32 KiB on a character boundary", async () => {
    const { cutToBytes, MAX_SESSION_INSTRUCTIONS_BYTES } = await import("../src/project-agents.ts");
    expect(cutToBytes("abc", 10)).toBe("abc");
    expect(cutToBytes("aé", 2)).toBe("a");
    const long = "é".repeat(MAX_SESSION_INSTRUCTIONS_BYTES);
    const db = openTestDb();
    await migrate(db);
    const store = new OrchestraStore(db);
    const owner = { id: "alice", tenant: "dev", login: "alice@dev.local" };
    const { project } = await store.createProject(owner, { name: "Stock", key: "stock" });
    const lines: string[] = [];
    const agents = new ProjectAgentStore(db, { projectAgents: async () => [{ ...SUPPLY, lead: { id: "planner", instructions: long } }] }, undefined, (line) => lines.push(line));
    await agents.set(owner, project.id, "supply-chain");
    const layer = await agents.sessionLayer(project.id, "lead");
    expect(new TextEncoder().encode(layer.instructions!).length).toBe(MAX_SESSION_INSTRUCTIONS_BYTES);
    expect(lines).toEqual(["project agent: the instructions of supply-chain are over 32 KiB; the session gets the first 32 KiB"]);
    expect((await agents.sessionLayer(project.id, "worker")).instructions).toBe("Build.");
    await db.close();
  });
});
