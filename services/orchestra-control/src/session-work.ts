import { allows, type Role, type SessionWorkLink, type WorkItemDetail } from "@orchestra/orchestra-contract";
import type { Db, Tx } from "./db.ts";
import { OrchestraError, type Caller } from "./store.ts";
import { WorkStore } from "./work.ts";

interface ProjectAccessRow { state: string; role: string }
interface LinkRow {
  projectId: string;
  itemId: string;
  workItemTitle: string;
  workItemState: SessionWorkLink["workItemState"];
  sessionId: string;
  sandboxName: string;
  linkedAt: string;
  linkedBy: string;
  role: SessionWorkLink["role"];

}
const LINK_SELECT = `SELECT s.project_id AS projectId, s.item_id AS itemId, w.title AS workItemTitle,
  w.state AS workItemState, s.session_id AS sessionId, s.sandbox_name AS sandboxName,
  s.linked_at AS linkedAt, s.linked_by AS linkedBy, s.role
  FROM work_sessions s JOIN work_items w ON w.id = s.item_id`;

/** Person-owned Sand session associations; Sand session data remains private to its owner. */
export class SessionWorkStore {
  constructor(readonly db: Db, private readonly work: WorkStore, private readonly now: () => Date = () => new Date()) {}

  private async projectAccess(tx: Tx, caller: Caller, projectId: string, level: "read" | "write"): Promise<ProjectAccessRow> {
    const project = await tx.get<ProjectAccessRow>(
      `SELECT p.state, m.role FROM projects p JOIN project_members m ON m.project_id = p.id
       WHERE p.id = ? AND p.tenant_id = ? AND m.user_id = ?`,
      projectId, caller.tenant, caller.id,
    );
    if (!project) throw new OrchestraError("not_found", "no such project");
    if (!allows(project.role as Role, level)) throw new OrchestraError("forbidden", "only a project member may link sessions");
    if (level === "write" && project.state !== "active") throw new OrchestraError("invalid_state", "the project is archived");
    return project;
  }

  async link(caller: Caller, projectId: string, input: {
    sessionId: string;
    sandboxName: string;
    workItemId?: string;
    clientItemId?: string;
    prompt?: string;
    title?: string;
  }): Promise<WorkItemDetail> {
    const item = input.workItemId
      ? await this.work.get(caller, projectId, input.workItemId)
      : await this.work.createSessionItem(caller, projectId, {
        clientItemId: input.clientItemId!,
        prompt: input.prompt ?? "",
        sandboxName: input.sandboxName,
        ...(input.title ? { title: input.title } : {}),
      });
    if (item.projectId !== projectId) throw new OrchestraError("not_found", "no such work item");

    const itemId = await this.db.tx(async (tx) => {
      await this.projectAccess(tx, caller, projectId, "write");
      const existing = await tx.get<{ project_id: string; item_id: string; linked_by: string }>(
        "SELECT project_id, item_id, linked_by FROM work_sessions WHERE session_id = ?", input.sessionId,
      );
      if (existing) {
        if (existing.project_id !== projectId || existing.item_id !== item.id || existing.linked_by !== caller.id) {
          throw new OrchestraError("conflict", "the session is already linked to another work item");
        }
        return existing.item_id;
      }
      const selected = await tx.get<{ state: string; claim_holder: string | null; cause: string }>(
        "SELECT state, claim_holder, cause FROM work_items WHERE id = ? AND project_id = ?", item.id, projectId,
      );
      if (!selected) throw new OrchestraError("not_found", "no such work item");
      const newSessionWork = selected.state === "in_work" && selected.claim_holder === null && selected.cause === "session_created";
      if (selected.state !== "ready" && !newSessionWork) throw new OrchestraError("invalid_state", "a session can only be linked to ready or person-created in-work items");
      const count = await tx.get<{ count: number }>("SELECT COUNT(*) AS count FROM work_sessions WHERE item_id = ?", item.id);
      const role = Number(count?.count ?? 0) === 0 ? "primary" : "follow-up";
      const linkedAt = this.now().toISOString();
      await tx.run(
        `INSERT INTO work_sessions (session_id, project_id, item_id, sandbox_name, linked_at, linked_by, role, status)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'active')`,
        input.sessionId, projectId, item.id, input.sandboxName, linkedAt, caller.id, role,
      );
      await tx.run(
        `INSERT INTO audit (id, at, actor, action, result, project_id, target, details)
         VALUES (?, ?, ?, 'work_session.linked', 'ok', ?, ?, ?)`,
        crypto.randomUUID(), linkedAt, caller.id, projectId, item.id,
        JSON.stringify({ sessionId: input.sessionId, role }),
      );
      return item.id;
    });
    return this.work.get(caller, projectId, itemId);
  }

  async linksForProject(caller: Caller, projectId: string): Promise<SessionWorkLink[]> {
    return this.db.tx(async (tx) => {
      await this.projectAccess(tx, caller, projectId, "read");
      const rows = await tx.all<LinkRow>(`${LINK_SELECT} WHERE s.project_id = ? ORDER BY s.linked_at, s.session_id`, projectId);
      return rows.map((row) => ({ ...row }));
    });
  }

  async linksForItem(caller: Caller, projectId: string, itemId: string): Promise<SessionWorkLink[]> {
    const item = await this.work.get(caller, projectId, itemId);
    if (item.projectId !== projectId) throw new OrchestraError("not_found", "no such work item");
    return this.db.tx(async (tx) => {
      await this.projectAccess(tx, caller, projectId, "read");
      const rows = await tx.all<LinkRow>(`${LINK_SELECT} WHERE s.project_id = ? AND s.item_id = ? ORDER BY s.linked_at, s.session_id`, projectId, itemId);
      return rows.map((row) => ({ ...row }));
    });
  }

}
