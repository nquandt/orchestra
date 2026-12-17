/**
 * The Agent Plane client of Orchestra (docs/design/project-agents.md §7). Orchestra calls Agent Plane as itself, with
 * an app-only token of its service identity (the app role `AgentPlane.Invoke`):
 *
 * - `GET /v1/version`: `features` must have `orchestra.projects` (Agent Plane 0.17.0 or later);
 * - `GET /v1/services/orchestra/projects/{key}/agents`: the agents whose registry names the project, with the
 *   instructions of the lead and worker personas and the agent's MCP servers. 404 when Agent Plane has no Orchestra
 *   app ID set.
 *
 * Every failure means "not connected": the caller starts sessions as before. Token values never enter errors or logs.
 */
import type { TokenProvider } from "./sand.ts";

export interface AgentPlanePersona {
  id: string;
  instructions: string | null;
}

export interface AgentPlaneMcp {
  servers: Record<string, { gateway: string; tools: string[] }>;
}

/** One agent of `GET /v1/services/orchestra/projects/{key}/agents`. */
export interface ProjectAgentDefinition {
  id: string;
  displayName: string;
  description: string;
  team: string;
  lead: AgentPlanePersona | null;
  worker: AgentPlanePersona | null;
  /** An agent with no personas: the instructions of its sessions. */
  instructions: string | null;
  mcp: AgentPlaneMcp | null;
}

export interface AgentPlaneApi {
  /** The agents that name the project key; null when Agent Plane is not connected (no feature, 404, an error). */
  projectAgents(key: string): Promise<ProjectAgentDefinition[] | null>;
}

export const AGENTPLANE_FEATURE = "orchestra.projects";
const CACHE_MS = 5 * 60_000;

export interface HttpAgentPlaneOptions {
  baseUrl: string;
  tokenProvider: TokenProvider;
  fetch?: (url: string, init: RequestInit) => Promise<Response>;
  now?: () => number;
  log?: (line: string) => void;
}

const asString = (value: unknown): string | null => (typeof value === "string" ? value : null);

function persona(value: unknown): AgentPlanePersona | null {
  if (!value || typeof value !== "object") return null;
  const id = asString((value as { id?: unknown }).id);
  return id ? { id, instructions: asString((value as { instructions?: unknown }).instructions) } : null;
}

function mcp(value: unknown): AgentPlaneMcp | null {
  const servers = value && typeof value === "object" ? (value as { servers?: unknown }).servers : null;
  if (!servers || typeof servers !== "object") return null;
  const out: AgentPlaneMcp["servers"] = {};
  for (const [name, server] of Object.entries(servers as Record<string, unknown>)) {
    const gateway = asString((server as { gateway?: unknown } | null)?.gateway);
    const tools = (server as { tools?: unknown } | null)?.tools;
    if (!gateway || !Array.isArray(tools) || !tools.every((tool) => typeof tool === "string")) continue;
    out[name] = { gateway, tools: tools as string[] };
  }
  return Object.keys(out).length > 0 ? { servers: out } : null;
}

/** Reads one agent of the answer; null when a required field is missing. */
export function parseProjectAgent(value: unknown): ProjectAgentDefinition | null {
  if (!value || typeof value !== "object") return null;
  const v = value as Record<string, unknown>;
  const id = asString(v.id);
  if (!id) return null;
  return {
    id,
    displayName: asString(v.displayName) ?? id,
    description: asString(v.description) ?? "",
    team: asString(v.team) ?? "",
    lead: persona(v.lead),
    worker: persona(v.worker),
    instructions: asString(v.instructions),
    mcp: mcp(v.mcp),
  };
}

export class HttpAgentPlaneApi implements AgentPlaneApi {
  private readonly base: string;
  private readonly fetcher: NonNullable<HttpAgentPlaneOptions["fetch"]>;
  private readonly now: () => number;
  private feature: { ok: boolean; at: number } | null = null;
  private readonly cache = new Map<string, { at: number; agents: ProjectAgentDefinition[] | null }>();

  constructor(private readonly options: HttpAgentPlaneOptions) {
    this.base = options.baseUrl.replace(/\/+$/, "");
    this.fetcher = options.fetch ?? ((url, init) => fetch(url, init));
    this.now = options.now ?? Date.now;
  }

  private async get(path: string): Promise<Response> {
    const token = await this.options.tokenProvider.getToken();
    return this.fetcher(`${this.base}${path}`, { method: "GET", headers: { authorization: `Bearer ${token}`, accept: "application/json" } });
  }

  private async hasFeature(): Promise<boolean> {
    if (this.feature && this.now() - this.feature.at < CACHE_MS) return this.feature.ok;
    let ok = false;
    try {
      const response = await this.get("/v1/version");
      if (response.ok) {
        const body = (await response.json()) as { features?: unknown };
        ok = Array.isArray(body.features) && body.features.includes(AGENTPLANE_FEATURE);
      }
    } catch (error) {
      this.options.log?.(`agentplane: the version check failed: ${error instanceof Error ? error.message : "error"}`);
    }
    this.feature = { ok, at: this.now() };
    return ok;
  }

  async projectAgents(key: string): Promise<ProjectAgentDefinition[] | null> {
    const cached = this.cache.get(key);
    if (cached && this.now() - cached.at < CACHE_MS) return cached.agents;
    let agents: ProjectAgentDefinition[] | null = null;
    if (await this.hasFeature()) {
      try {
        const response = await this.get(`/v1/services/orchestra/projects/${encodeURIComponent(key)}/agents`);
        if (response.ok) {
          const body = (await response.json()) as { items?: unknown };
          agents = Array.isArray(body.items) ? body.items.map(parseProjectAgent).filter((a): a is ProjectAgentDefinition => a !== null) : [];
        } else {
          this.options.log?.(`agentplane: the agents of a project answered ${response.status}`);
        }
      } catch (error) {
        this.options.log?.(`agentplane: the agents of a project failed: ${error instanceof Error ? error.message : "error"}`);
      }
    }
    // A failure is cached for a short time only, so a fixed Agent Plane is seen soon.
    this.cache.set(key, { at: agents === null ? this.now() - CACHE_MS + 30_000 : this.now(), agents });
    return agents;
  }
}
