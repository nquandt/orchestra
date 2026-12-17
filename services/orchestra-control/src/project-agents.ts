/**
 * The team agent of a project (docs/design/project-agents.md §5). The link is active only when both sides agree:
 * the agent's registry entry in Agent Plane names the project key, and a project owner picks the agent here.
 *
 * - `GET /v1/projects/{id}/agent` (owner, member, viewer): whether Agent Plane is connected, the chosen agent and
 *   the agents that name this project. Instructions only as a short preview.
 * - `PUT /v1/projects/{id}/agent` `{ agentId }` (owner), `DELETE` (owner).
 * - `sessionLayer(projectId, role)`: the Sand `mcp` and `instructions` of a new session of the project: the lead
 *   persona for lead threads, the worker persona for children and dispatch. Any failure gives `{}`: the session
 *   starts as before.
 */
import type { ProjectAgent, ProjectAgentState } from "@orchestra/orchestra-contract";
import type { AgentPlaneApi, AgentPlaneMcp, ProjectAgentDefinition } from "./agentplane.ts";
import type { Db } from "./db.ts";
import { OrchestraError, type Caller } from "./store.ts";

/** The part of a new Sand session that comes from the project's agent. */
export interface AgentSessionLayer {
  mcp?: AgentPlaneMcp;
  instructions?: string;
}

export interface AgentSessionLayers {
  sessionLayer(projectId: string, role: "lead" | "worker"): Promise<AgentSessionLayer>;
}

const PREVIEW = 280;
/** Sand refuses `instructions` over 32 KiB (MAX_INSTRUCTIONS_BYTES); Agent Plane sets no maximum. */
export const MAX_SESSION_INSTRUCTIONS_BYTES = 32 * 1024;

/** The text cut to at most `max` UTF-8 bytes, on a character boundary. */
export function cutToBytes(text: string, max: number): string {
  const bytes = new TextEncoder().encode(text);
  if (bytes.length <= max) return text;
  return new TextDecoder().decode(bytes.slice(0, max)).replace(/\uFFFD$/, "");
}

function preview(text: string | null): string | null {
  if (!text) return null;
  const trimmed = text.trim();
  return trimmed.length > PREVIEW ? `${trimmed.slice(0, PREVIEW - 1)}…` : trimmed;
}

export function agentView(agent: ProjectAgentDefinition): ProjectAgent {
  return {
    id: agent.id,
    displayName: agent.displayName,
    description: agent.description,
    team: agent.team,
    lead: agent.lead?.id ?? null,
    worker: agent.worker?.id ?? null,
    instructionsPreview: preview(agent.lead?.instructions ?? agent.instructions),
    mcp: Object.entries(agent.mcp?.servers ?? {}).map(([name, server]) => ({ name, tools: server.tools })),
  };
}

interface ProjectRow {
  id: string;
  kind: string;
  key: string | null;
  state: string;
  role: string;
}

export class ProjectAgentStore implements AgentSessionLayers {
  constructor(
    readonly db: Db,
    private readonly agentPlane: AgentPlaneApi | null,
    private readonly now: () => Date = () => new Date(),
    private readonly log: (line: string) => void = () => {},
  ) {}

  private async project(caller: Caller, projectId: string): Promise<ProjectRow> {
    const row = await this.db.get<ProjectRow>(
      `SELECT p.id, p.kind, p.key, p.state, m.role FROM projects p JOIN project_members m ON m.project_id = p.id
       WHERE p.id = ? AND p.tenant_id = ? AND m.user_id = ?`,
      projectId, caller.tenant, caller.id,
    );
    if (!row) throw new OrchestraError("not_found", "no such project");
    return row;
  }

  private async chosen(projectId: string): Promise<string | null> {
    return (await this.db.get<{ agent_id: string }>("SELECT agent_id FROM project_agents WHERE project_id = ?", projectId))?.agent_id ?? null;
  }

  async get(caller: Caller, projectId: string): Promise<ProjectAgentState> {
    const project = await this.project(caller, projectId);
    const agentId = await this.chosen(projectId);
    const agents = project.key && this.agentPlane ? await this.agentPlane.projectAgents(project.key) : null;
    const available = (agents ?? []).map(agentView);
    return {
      key: project.key,
      connected: agents !== null,
      agentId,
      current: available.find((agent) => agent.id === agentId) ?? null,
      available,
    };
  }

  async set(caller: Caller, projectId: string, agentId: string): Promise<ProjectAgentState> {
    const project = await this.project(caller, projectId);
    if (project.role !== "owner") throw new OrchestraError("forbidden", "only a project owner may choose the project's agent");
    if (project.state !== "active") throw new OrchestraError("invalid_state", "the project is archived");
    if (project.kind !== "project" || !project.key) throw new OrchestraError("invalid_state", "a workspace has no agent; only a shared project with a key has one");
    if (!this.agentPlane) throw new OrchestraError("unavailable", "Agent Plane is not connected to this Orchestra");
    const agents = await this.agentPlane.projectAgents(project.key);
    if (agents === null) throw new OrchestraError("unavailable", "Agent Plane did not answer; try again later");
    if (!agents.some((agent) => agent.id === agentId)) {
      throw new OrchestraError("invalid_input", `the agent "${agentId}" does not name this project (${project.key}) in its registry entry`);
    }
    const at = this.now().toISOString();
    await this.db.tx(async (tx) => {
      await tx.run(
        `INSERT INTO project_agents (project_id, agent_id, updated_by, updated_at) VALUES (?, ?, ?, ?)
         ON CONFLICT (project_id) DO UPDATE SET agent_id = excluded.agent_id, updated_by = excluded.updated_by, updated_at = excluded.updated_at`,
        projectId, agentId, caller.id, at,
      );
      await tx.run(
        "INSERT INTO audit (id, at, actor, action, result, project_id, target, details) VALUES (?, ?, ?, 'project_agent.set', 'ok', ?, ?, ?)",
        crypto.randomUUID(), at, caller.id, projectId, agentId, JSON.stringify({ agentId }),
      );
    });
    return this.get(caller, projectId);
  }

  async remove(caller: Caller, projectId: string): Promise<ProjectAgentState> {
    const project = await this.project(caller, projectId);
    if (project.role !== "owner") throw new OrchestraError("forbidden", "only a project owner may remove the project's agent");
    const at = this.now().toISOString();
    await this.db.tx(async (tx) => {
      const removed = await tx.get<{ agent_id: string }>("DELETE FROM project_agents WHERE project_id = ? RETURNING agent_id", projectId);
      if (removed) {
        await tx.run(
          "INSERT INTO audit (id, at, actor, action, result, project_id, target, details) VALUES (?, ?, ?, 'project_agent.removed', 'ok', ?, ?, ?)",
          crypto.randomUUID(), at, caller.id, projectId, removed.agent_id, JSON.stringify({ agentId: removed.agent_id }),
        );
      }
    });
    return this.get(caller, projectId);
  }

  async sessionLayer(projectId: string, role: "lead" | "worker"): Promise<AgentSessionLayer> {
    try {
      const row = await this.db.get<{ agent_id: string; key: string | null }>(
        "SELECT a.agent_id, p.key FROM project_agents a JOIN projects p ON p.id = a.project_id WHERE a.project_id = ?",
        projectId,
      );
      if (!row?.key || !this.agentPlane) return {};
      const agents = await this.agentPlane.projectAgents(row.key);
      // The registry no longer names the project: the link is not active, and the session starts as before.
      const agent = agents?.find((candidate) => candidate.id === row.agent_id);
      if (!agent) return {};
      const full = (role === "lead" ? agent.lead : agent.worker)?.instructions ?? agent.instructions;
      const instructions = full ? cutToBytes(full, MAX_SESSION_INSTRUCTIONS_BYTES) : null;
      if (full && instructions !== full) this.log(`project agent: the instructions of ${agent.id} are over 32 KiB; the session gets the first 32 KiB`);
      return {
        ...(agent.mcp ? { mcp: agent.mcp } : {}),
        ...(instructions ? { instructions } : {}),
      };
    } catch (error) {
      this.log(`project agent: the session layer failed: ${error instanceof Error ? error.message : "error"}`);
      return {};
    }
  }
}
