import { createHash } from "node:crypto";
import type { PersonWorkCommentBody, WorkComment } from "@orchestra/orchestra-contract";
import type { Db, Tx } from "./db.ts";
import { looksLikeSecret, OrchestraError, type Caller } from "./store.ts";

interface CommentRow {
  id: string;
  project_id: string;
  item_id: string;
  user_id: string;
  session_id: string;
  text: string;
  created_at: string;
}

export interface WorkCommentArgs {
  itemId: string;
  text: string;
}

const commentId = (sessionId: string, clientId: string) => `wcm_${createHash("sha256").update(`${sessionId}\n${clientId}`).digest("hex").slice(0, 32)}`;
const personCommentId = (projectId: string, userId: string, clientCommentId: string) => `wcp_${createHash("sha256").update(`${projectId}\n${userId}\n${clientCommentId}`).digest("hex").slice(0, 32)}`;
const commentView = (row: CommentRow): WorkComment => ({
  id: row.id, projectId: row.project_id, itemId: row.item_id, author: row.user_id,
  sessionId: row.session_id, authorKind: row.session_id ? "agent" : "person", text: row.text, createdAt: row.created_at,
});

async function writeAccess(tx: Tx, caller: Caller, projectId: string): Promise<void> {
  const project = await tx.get<{ state: string; role: string }>(
    `SELECT p.state, m.role FROM projects p JOIN project_members m ON m.project_id = p.id
     WHERE p.id = ? AND p.tenant_id = ? AND m.user_id = ?`,
    projectId, caller.tenant, caller.id,
  );
  if (!project) throw new OrchestraError("not_found", "no such project");
  if (project.role !== "owner" && project.role !== "member") throw new OrchestraError("forbidden", "only a project member may comment on work");
  if (project.state !== "active") throw new OrchestraError("invalid_state", "the project is archived");
}

async function requireSessionLink(tx: Tx, caller: Caller, projectId: string, itemId: string, sessionId: string): Promise<void> {
  const linked = await tx.get<{ linked: number }>(
    `SELECT 1 AS linked FROM agent_work_links
     WHERE project_id = ? AND item_id = ? AND session_id = ? AND person_id = ?
     UNION ALL
     SELECT 1 AS linked FROM dispatches
     WHERE project_id = ? AND item_id = ? AND session_id = ? AND requested_by = ?
     LIMIT 1`,
    projectId, itemId, sessionId, caller.id, projectId, itemId, sessionId, caller.id,
  );
  if (!linked) throw new OrchestraError("forbidden", "this session is not linked to the work item");
}

/**
 * Adds a comment from an agent session to a work item linked to that session. `(sessionId, clientId)` is the
 * idempotency key: a retry with the same content returns the stored comment; different content is a conflict.
 */
export async function addWorkComment(db: Db, caller: Caller, projectId: string, sessionId: string, clientId: string, args: WorkCommentArgs): Promise<WorkComment> {
  if ([projectId, sessionId, clientId, args.itemId].some(looksLikeSecret)) throw new OrchestraError("secret_detected", "a comment identifier looks like a secret");
  if (looksLikeSecret(args.text)) throw new OrchestraError("secret_detected", "comment text looks like a secret");
  const text = args.text.trim();
  if (!text || Buffer.byteLength(text, "utf8") > 16 * 1024) throw new OrchestraError("invalid_input", "comment text must be 1 to 16384 bytes");
  const id = commentId(sessionId, clientId);
  return db.tx(async (tx) => {
    await writeAccess(tx, caller, projectId);
    const item = await tx.get<{ project_id: string }>("SELECT project_id FROM work_items WHERE id = ?", args.itemId);
    if (!item || item.project_id !== projectId) throw new OrchestraError("not_found", "no such work item");
    await requireSessionLink(tx, caller, projectId, args.itemId, sessionId);
    const at = new Date().toISOString();
    const inserted = await tx.get<{ id: string }>(
      `INSERT INTO work_comments (id, project_id, item_id, user_id, session_id, client_id, text, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (session_id, client_id) DO NOTHING RETURNING id`,
      id, projectId, args.itemId, caller.id, sessionId, clientId, text, at,
    );
    const row = await tx.get<CommentRow>(
      "SELECT id, project_id, item_id, user_id, session_id, text, created_at FROM work_comments WHERE session_id = ? AND client_id = ?",
      sessionId, clientId,
    );
    if (!row) throw new OrchestraError("conflict", "the work comment could not be stored");
    if (row.project_id !== projectId || row.item_id !== args.itemId || row.user_id !== caller.id || row.text !== text) {
      throw new OrchestraError("conflict", "the client id was already used for a different comment");
    }
    if (inserted) {
      await tx.run(
        "INSERT INTO audit (id, at, actor, action, result, project_id, target, details) VALUES (?, ?, ?, 'work_comment.added', 'ok', ?, ?, ?)",
        crypto.randomUUID(), at, caller.id, projectId, id, JSON.stringify({ itemId: args.itemId, sessionId, clientId }),
      );
    }
    return commentView(row);
  });
}

/** Adds a person comment. `(projectId, userId, clientCommentId)` binds retries to the original item and text. */
export async function addPersonWorkComment(db: Db, caller: Caller, projectId: string, itemId: string, args: PersonWorkCommentBody): Promise<WorkComment> {
  if ([projectId, itemId, args.clientCommentId].some(looksLikeSecret)) throw new OrchestraError("secret_detected", "a comment identifier looks like a secret");
  if (looksLikeSecret(args.text)) throw new OrchestraError("secret_detected", "comment text looks like a secret");
  const text = args.text.trim();
  if (!text || text.length > 4000) throw new OrchestraError("invalid_input", "comment text must be 1 to 4000 characters");
  const id = personCommentId(projectId, caller.id, args.clientCommentId);
  return db.tx(async (tx) => {
    await writeAccess(tx, caller, projectId);
    const item = await tx.get<{ project_id: string }>("SELECT project_id FROM work_items WHERE id = ?", itemId);
    if (!item || item.project_id !== projectId) throw new OrchestraError("not_found", "no such work item");
    const at = new Date().toISOString();
    const inserted = await tx.get<{ id: string }>(
      `INSERT INTO person_work_comments (id, project_id, item_id, user_id, client_comment_id, text, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT (project_id, user_id, client_comment_id) DO NOTHING RETURNING id`,
      id, projectId, itemId, caller.id, args.clientCommentId, text, at,
    );
    const row = await tx.get<CommentRow>(
      "SELECT id, project_id, item_id, user_id, '' AS session_id, text, created_at FROM person_work_comments WHERE project_id = ? AND user_id = ? AND client_comment_id = ?",
      projectId, caller.id, args.clientCommentId,
    );
    if (!row) throw new OrchestraError("conflict", "the work comment could not be stored");
    if (row.project_id !== projectId || row.item_id !== itemId || row.user_id !== caller.id || row.text !== text) {
      throw new OrchestraError("conflict", "the client comment id was already used for a different comment");
    }
    if (inserted) {
      await tx.run(
        "INSERT INTO audit (id, at, actor, action, result, project_id, target, details) VALUES (?, ?, ?, 'work_comment.added', 'ok', ?, ?, ?)",
        crypto.randomUUID(), at, caller.id, projectId, id, JSON.stringify({ itemId, clientCommentId: args.clientCommentId, authorKind: "person" }),
      );
    }
    return commentView(row);
  });
}

export async function listWorkCommentFeed(db: Db, caller: Caller, projectId: string, itemId: string): Promise<{ items: WorkComment[]; canComment: boolean }> {
  return db.tx(async (tx) => {
    const membership = await tx.get<{ role: string; state: string }>(
      `SELECT m.role, p.state FROM projects p JOIN project_members m ON m.project_id = p.id
       WHERE p.id = ? AND p.tenant_id = ? AND m.user_id = ?`,
      projectId, caller.tenant, caller.id,
    );
    if (!membership) throw new OrchestraError("not_found", "no such project");
    const item = await tx.get<{ project_id: string }>("SELECT project_id FROM work_items WHERE id = ?", itemId);
    if (!item || item.project_id !== projectId) throw new OrchestraError("not_found", "no such work item");
    const rows = await tx.all<CommentRow>(
      `SELECT id, project_id, item_id, user_id, session_id, text, created_at FROM work_comments WHERE project_id = ? AND item_id = ?
       UNION ALL
       SELECT id, project_id, item_id, user_id, '' AS session_id, text, created_at FROM person_work_comments WHERE project_id = ? AND item_id = ?
       ORDER BY created_at, id`,
      projectId, itemId, projectId, itemId,
    );
    return {
      items: rows.map(commentView),
      canComment: membership.state === "active" && (membership.role === "owner" || membership.role === "member"),
    };
  });
}
export async function listWorkComments(db: Db, caller: Caller, projectId: string, itemId: string): Promise<WorkComment[]> {
  return (await listWorkCommentFeed(db, caller, projectId, itemId)).items;
}
