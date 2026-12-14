import { createHash } from "node:crypto";
import type { ProjectMemoryEntry, ProjectMemoryList } from "@orchestra/orchestra-contract";
import { looksLikeSecret, OrchestraError, type Caller } from "./store.ts";
import type { Db, Tx } from "./db.ts";

interface MemoryRow {
  id: string;
  project_id: string;
  user_id: string;
  session_id: string;
  text: string;
  created_at: string;
}

const entryView = (row: MemoryRow): ProjectMemoryEntry => ({
  id: row.id, projectId: row.project_id, author: row.user_id, sessionId: row.session_id, text: row.text, createdAt: row.created_at,
});

async function projectWriteAccess(tx: Tx, caller: Caller, projectId: string): Promise<void> {
  const project = await tx.get<{ state: string; role: string }>(
    `SELECT p.state, m.role FROM projects p JOIN project_members m ON m.project_id = p.id
     WHERE p.id = ? AND p.tenant_id = ? AND m.user_id = ?`,
    projectId, caller.tenant, caller.id,
  );
  if (!project) throw new OrchestraError("not_found", "no such project");
  if (project.role !== "owner" && project.role !== "member") throw new OrchestraError("forbidden", "only a project member may change memory");
  if (project.state !== "active") throw new OrchestraError("invalid_state", "the project is archived");
}

export class AgentMemoryStore {
  constructor(readonly db: Db, private readonly now: () => Date = () => new Date()) {}

  async add(caller: Caller, projectId: string, sessionId: string, clientId: string, text: string): Promise<ProjectMemoryEntry> {
    const normalized = text.trim();
    if (!normalized || Buffer.byteLength(normalized, "utf8") > 16 * 1024) {
      throw new OrchestraError("invalid_input", "memory text must be 1 to 16384 bytes");
    }
    if (looksLikeSecret(normalized)) throw new OrchestraError("secret_detected", "memory text looks like a secret");
    const id = `mem_${createHash("sha256").update(`${sessionId}\n${clientId}`).digest("hex").slice(0, 32)}`;
    return this.db.tx(async (tx) => {
      await projectWriteAccess(tx, caller, projectId);
      const at = this.now().toISOString();
      const inserted = await tx.get<{ id: string }>(
        `INSERT INTO project_memory_entries (id, project_id, user_id, session_id, client_id, text, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT (project_id, session_id, client_id) DO NOTHING RETURNING id`,
        id, projectId, caller.id, sessionId, clientId, normalized, at,
      );
      const row = await tx.get<MemoryRow>(
        "SELECT id, project_id, user_id, session_id, text, created_at FROM project_memory_entries WHERE project_id = ? AND session_id = ? AND client_id = ?",
        projectId, sessionId, clientId,
      );
      if (!row) throw new OrchestraError("conflict", "the memory entry could not be stored");
      if (row.user_id !== caller.id || row.text !== normalized) throw new OrchestraError("conflict", "the client id was already used for different memory");
      if (inserted) {
        await tx.run(
          "INSERT INTO audit (id, at, actor, action, result, project_id, target, details) VALUES (?, ?, ?, 'project_memory.added', 'ok', ?, ?, ?)",
          crypto.randomUUID(), at, caller.id, projectId, id, JSON.stringify({ sessionId, clientId }),
        );
      }
      return entryView(row);
    });
  }

  /** The memory of a project, newest first, for any project member (an archived project too). */
  async list(caller: Caller, projectId: string, page: { limit: number; before?: string }): Promise<ProjectMemoryList> {
    return this.db.tx(async (tx) => {
      const member = await tx.get<{ role: string }>(
        `SELECT m.role FROM projects p JOIN project_members m ON m.project_id = p.id
         WHERE p.id = ? AND p.tenant_id = ? AND m.user_id = ?`,
        projectId, caller.tenant, caller.id,
      );
      if (!member) throw new OrchestraError("not_found", "no such project");
      let rows: MemoryRow[];
      const columns = "SELECT id, project_id, user_id, session_id, text, created_at FROM project_memory_entries";
      if (page.before === undefined) {
        rows = await tx.all<MemoryRow>(`${columns} WHERE project_id = ? ORDER BY created_at DESC, id DESC LIMIT ?`, projectId, page.limit + 1);
      } else {
        const cursor = await tx.get<{ created_at: string }>("SELECT created_at FROM project_memory_entries WHERE project_id = ? AND id = ?", projectId, page.before);
        if (!cursor) throw new OrchestraError("invalid_input", "before is not an entry of this project");
        rows = await tx.all<MemoryRow>(
          `${columns} WHERE project_id = ? AND (created_at < ? OR (created_at = ? AND id < ?)) ORDER BY created_at DESC, id DESC LIMIT ?`,
          projectId, cursor.created_at, cursor.created_at, page.before, page.limit + 1,
        );
      }
      const items = rows.slice(0, page.limit).map(entryView);
      return { items, next: rows.length > page.limit ? items[items.length - 1]!.id : null };
    });
  }
}
