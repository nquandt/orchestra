/**
 * Agent tool capabilities (O1). Orchestra writes one row before each Sand session it starts: a lead thread, a delegated
 * child, or a dispatch try. A call through the Sand relay (mcp.ts) finds its row by the `orchestra.*` labels of the
 * Sand session (x-sand-labels). The person (x-sand-user) must be the person of the row; the first call pins the Sand
 * session (x-sand-session), later calls must come from that session. Orchestra also pins the session when Sand answers
 * the create call.
 *
 * Lifetime: a lead capability lasts LEAD_TTL_MS from its last thread activity (a Sand event of the thread, or a tool
 * call); a child or dispatch capability has a fixed TTL. A revoke is final. Revokes: thread archive (the lead and its
 * children), delegation stop / reject / end, dispatch end, project archive, and the Sand events of the pinned session
 * (a lead: session.deleted only; a child or dispatch: also session.stopped and sandbox.lost).
 */
import { createHash } from "node:crypto";
import { agentToolsFor, type AgentCapabilityKind } from "@orchestra/orchestra-contract";
import type { Db, Statement, Tx } from "./db.ts";

export const LEAD_TTL_MS = 24 * 60 * 60_000;
export const FIXED_TTL_MS = 12 * 60 * 60_000;
/**
 * The Sand time limit of a dispatch try or a child session (Sand `limits.timeoutSeconds`): the lifetime of its agent
 * tool capability (12 hours), after which the agent tools stop anyway. A lead session has no limit (its capability
 * renews). No turn limit: no Orchestra setting fits it.
 */
export const WORKER_TIMEOUT_SECONDS = FIXED_TTL_MS / 1000;

export interface CapabilityRow {
  id: string;
  kind: AgentCapabilityKind;
  ref_id: string;
  project_id: string;
  person_id: string;
  thread_id: string | null;
  item_id: string | null;
  attempt: string;
  sand_session_id: string | null;
  tools: string;
  expires_at: string;
  revoked_at: string | null;
  revoke_reason: string | null;
}

export interface IssueInput {
  kind: AgentCapabilityKind;
  /** The thread id (lead), the delegation id (child) or the dispatch id (dispatch). */
  refId: string;
  projectId: string;
  personId: string;
  threadId?: string | null;
  /** The work item of the session; it is linked to the session when the session is pinned. */
  itemId?: string | null;
  /** The Sand client request id of the create call: a new try of the same ref gets a new capability. */
  attempt: string;
}

const capabilityId = (kind: string, refId: string, attempt: string) =>
  `cap_${createHash("sha256").update(`${kind}\n${refId}\n${attempt}`).digest("hex").slice(0, 32)}`;
const ttl = (kind: AgentCapabilityKind) => (kind === "lead" ? LEAD_TTL_MS : FIXED_TTL_MS);
const plus = (at: string, ms: number) => new Date(Date.parse(at) + ms).toISOString();

/**
 * Write (or keep) the capability of a Sand create call. Idempotent for the same try: a live row keeps its pin and,
 * for a child or dispatch, its expiry; a revoked row stays revoked. A live try revokes the other tries of the same ref.
 */
export async function issueCapability(tx: Tx, input: IssueInput, at: string): Promise<string> {
  const id = capabilityId(input.kind, input.refId, input.attempt);
  const tools = JSON.stringify(agentToolsFor(input.kind).map((tool) => tool.name));
  await tx.run(
    `INSERT INTO agent_capabilities (id, kind, ref_id, project_id, person_id, thread_id, item_id, attempt, sand_session_id,
     tools, expires_at, revoked_at, revoke_reason, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, NULL, NULL, ?, ?)
     ON CONFLICT (id) DO UPDATE SET updated_at = excluded.updated_at,
       expires_at = CASE WHEN agent_capabilities.kind = 'lead' AND agent_capabilities.revoked_at IS NULL
         THEN excluded.expires_at ELSE agent_capabilities.expires_at END`,
    id, input.kind, input.refId, input.projectId, input.personId, input.threadId ?? null, input.itemId ?? null,
    input.attempt, tools, plus(at, ttl(input.kind)), at, at,
  );
  // Only a live try replaces the others: issuing a revoked (older) try again changes nothing.
  const own = await tx.get<{ revoked_at: string | null }>("SELECT revoked_at FROM agent_capabilities WHERE id = ?", id);
  if (own && own.revoked_at === null) {
    await tx.run(
      `UPDATE agent_capabilities SET revoked_at = ?, revoke_reason = 'replaced', updated_at = ?
       WHERE kind = ? AND ref_id = ? AND id <> ? AND revoked_at IS NULL`,
      at, at, input.kind, input.refId, id,
    );
  }
  return id;
}

const linkItemStatement = (row: CapabilityRow, itemId: string, sessionId: string, at: string): Statement => ({
  sql: `INSERT INTO agent_work_links (project_id, item_id, person_id, session_id, linked_at)
        VALUES (?, ?, ?, ?, ?) ON CONFLICT (session_id, item_id) DO NOTHING`,
  params: [row.project_id, itemId, row.person_id, sessionId, at],
});

async function linkItem(tx: Tx, row: CapabilityRow, sessionId: string, at: string): Promise<void> {
  if (!row.item_id) return;
  const { sql, params = [] } = linkItemStatement(row, row.item_id, sessionId, at);
  await tx.run(sql, ...params);
}

/**
 * Pin the Sand session that Sand gave for the create call of this try. A capability already pinned to another
 * session is revoked: two sessions claim the same labels.
 */
export async function bindCapabilitySession(db: Db, input: Pick<IssueInput, "kind" | "refId" | "attempt">, sessionId: string, at: string): Promise<void> {
  const id = capabilityId(input.kind, input.refId, input.attempt);
  await db.tx(async (tx) => {
    const row = await tx.get<CapabilityRow>("SELECT * FROM agent_capabilities WHERE id = ?", id);
    if (!row) return;
    if (row.sand_session_id === null) {
      await tx.batch([
        { sql: "UPDATE agent_capabilities SET sand_session_id = ?, updated_at = ? WHERE id = ? AND sand_session_id IS NULL", params: [sessionId, at, id] },
        ...(row.item_id ? [linkItemStatement(row, row.item_id, sessionId, at)] : []),
      ]);
    } else if (row.sand_session_id !== sessionId) {
      await revokeWhere(tx, "id = ?", [id], "session_mismatch", at);
    }
  });
}

const revokeWhereStatement = (where: string, params: unknown[], reason: string, at: string): Statement => ({
  sql: `UPDATE agent_capabilities SET revoked_at = ?, revoke_reason = ?, updated_at = ? WHERE revoked_at IS NULL AND (${where})`,
  params: [at, reason, at, ...params],
});

async function revokeWhere(tx: Tx, where: string, params: unknown[], reason: string, at: string): Promise<void> {
  const { sql, params: values = [] } = revokeWhereStatement(where, params, reason, at);
  await tx.run(sql, ...values);
}

/** The statement that revokes the capabilities of one ref (all its tries), to run in a batch (db.ts). */
export const revokeRefStatement = (kind: AgentCapabilityKind, refId: string, reason: string, at: string): Statement =>
  revokeWhereStatement("kind = ? AND ref_id = ?", [kind, refId], reason, at);

/** Revoke the capabilities of one ref (all its tries). */
export const revokeRef = (tx: Tx, kind: AgentCapabilityKind, refId: string, reason: string, at: string) =>
  revokeWhere(tx, "kind = ? AND ref_id = ?", [kind, refId], reason, at);

/** Revoke a lead thread and all its children. */
export const revokeThread = (tx: Tx, threadId: string, reason: string, at: string) =>
  revokeWhere(tx, "(kind = 'lead' AND ref_id = ?) OR (kind = 'child' AND thread_id = ?)", [threadId, threadId], reason, at);

/** Revoke all capabilities of a project. */
export const revokeProject = (tx: Tx, projectId: string, reason: string, at: string) =>
  revokeWhere(tx, "project_id = ?", [projectId], reason, at);

/**
 * A Sand event of a session: session.stopped, session.deleted or sandbox.lost revoke the capability pinned to it.
 * A lead keeps its capability on session.stopped (paused or failed) and sandbox.lost: the thread stays open, and the
 * person can continue it in the same Sand session. Only session.deleted, a thread archive, a project archive or the TTL
 * end a lead capability. A stopped or lost sandbox cannot call while it does not run.
 */
/** The statement that revokes the capabilities a Sand event ends, or null when the event ends none. */
export function revokeForSandEventStatement(event: { type: string; sessionId: string; status?: string }, at: string): Statement | null {
  if (event.type !== "session.stopped" && event.type !== "session.deleted" && event.type !== "sandbox.lost") return null;
  const keepLead = event.type !== "session.deleted";
  return revokeWhereStatement(keepLead ? "sand_session_id = ? AND kind <> 'lead'" : "sand_session_id = ?", [event.sessionId], event.type, at);
}

export async function revokeForSandEvent(tx: Tx, event: { type: string; sessionId: string; status?: string }, at: string): Promise<void> {
  const statement = revokeForSandEventStatement(event, at);
  if (statement) await tx.run(statement.sql, ...(statement.params ?? []));
}

/** Thread activity renews a live lead capability. */
export async function renewLeadCapability(tx: Tx, threadId: string, at: string): Promise<void> {
  await tx.run(
    "UPDATE agent_capabilities SET expires_at = ?, updated_at = ? WHERE kind = 'lead' AND ref_id = ? AND revoked_at IS NULL AND expires_at > ?",
    plus(at, LEAD_TTL_MS), at, threadId, at,
  );
}

export class CapabilityError extends Error {
  constructor(readonly code: "missing_labels" | "no_capability" | "revoked" | "expired" | "wrong_person" | "wrong_session", message: string) {
    super(message);
  }
}

export interface RelayFacts {
  /** x-sand-user: the object ID of the person. */
  user: string;
  /** x-sand-session: the chat session on the sandbox. */
  session: string;
  /** x-sand-labels: the labels of the session. */
  labels: Record<string, string>;
}

/** The labels of a relay call: a JSON object of strings. Null when the header is missing or not that. */
export function parseRelayLabels(header: string | null): Record<string, string> | null {
  if (!header) return null;
  let value: unknown;
  try {
    value = JSON.parse(header);
  } catch {
    return null;
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const labels: Record<string, string> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (typeof entry !== "string") return null;
    labels[key] = entry;
  }
  return labels;
}

function refOf(labels: Record<string, string>): { kind: AgentCapabilityKind; refId: string } | null {
  if (labels["orchestra.delegation"]) return { kind: "child", refId: labels["orchestra.delegation"] };
  if (labels["orchestra.dispatch"]) return { kind: "dispatch", refId: labels["orchestra.dispatch"] };
  if (labels["orchestra.thread"]) return { kind: "lead", refId: labels["orchestra.thread"] };
  return null;
}

/**
 * The live capability of a relay call. Pins the session on first use (and links the session's work item), renews a
 * lead. Throws CapabilityError.
 */
export async function resolveCapability(db: Db, facts: RelayFacts, at: string): Promise<CapabilityRow> {
  const ref = refOf(facts.labels);
  const project = facts.labels["orchestra.project"];
  if (!ref || !project) throw new CapabilityError("missing_labels", "the session has no Orchestra labels");
  return db.tx(async (tx) => {
    const rows = await tx.all<CapabilityRow>(
      "SELECT * FROM agent_capabilities WHERE kind = ? AND ref_id = ? ORDER BY created_at DESC, id", ref.kind, ref.refId,
    );
    if (rows.length === 0) throw new CapabilityError("no_capability", "this session has no Orchestra capability");
    const row = rows.find((candidate) => candidate.revoked_at === null);
    if (!row) throw new CapabilityError("revoked", "the Orchestra capability of this session was revoked");
    if (row.project_id !== project) throw new CapabilityError("no_capability", "the session labels do not match the capability");
    if (ref.kind === "child" && facts.labels["orchestra.thread"] !== row.thread_id) {
      throw new CapabilityError("no_capability", "the session labels do not match the capability");
    }
    if (row.person_id.toLowerCase() !== facts.user.toLowerCase()) throw new CapabilityError("wrong_person", "the capability belongs to another person");
    if (Date.parse(row.expires_at) <= Date.parse(at)) throw new CapabilityError("expired", "the Orchestra capability of this session expired");
    if (row.sand_session_id === null) {
      await tx.run("UPDATE agent_capabilities SET sand_session_id = ?, updated_at = ? WHERE id = ? AND sand_session_id IS NULL", facts.session, at, row.id);
      const pinned = await tx.get<{ sand_session_id: string | null }>("SELECT sand_session_id FROM agent_capabilities WHERE id = ?", row.id);
      if (pinned?.sand_session_id !== facts.session) throw new CapabilityError("wrong_session", "the capability belongs to another session");
      await linkItem(tx, row, facts.session, at);
      row.sand_session_id = facts.session;
    } else if (row.sand_session_id !== facts.session) {
      throw new CapabilityError("wrong_session", "the capability belongs to another session");
    }
    if (row.kind === "lead") await renewLeadCapability(tx, row.ref_id, at);
    return row;
  });
}
