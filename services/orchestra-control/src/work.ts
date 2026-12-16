import {
  type ClaimActionBody,
  type ClaimWorkItemBody,
  type CreateWorkItemBody,
  type CreateWorkLabelBody,
  type NeedsYouCard,
  type PromoteCause,
  type RecordWorkItemBody,
  type ReturnWorkItemBody,
  type UpdateWorkItemBody,
  type UpdateWorkLabelBody,
  type WorkClaimed,
  type WorkItem,
  type WorkItemDetail,
  type WorkLabel,
  type WorkLabelColor,
  type WorkReturnLimit,
  type WorkState,
  type SessionPullRequest,
  type WorkSubmission,
} from "@orchestra/orchestra-contract";
import { allows, parseGitHubPullRequestUrl, sessionWorkItemTitle } from "@orchestra/orchestra-contract";
import type { Db, Statement, Tx } from "./db.ts";
import { pullRequestsBySession } from "./sand-pull-requests.ts";
import { looksLikeSecret, OrchestraError, type Caller } from "./store.ts";

type ItemRow = {
  id: string;
  project_id: string;
  title: string;
  description: string;
  state: string;
  priority: number;
  created_at: string;
  updated_at: string;
  version: number;
  claim_holder: string | null;
  claim_number: number;
  claim_until: string | null;
  returns: number;
  parked_reason: string | null;
  cause: string;
  client_item_id: string;
  last_claim_holder: string | null;
  sponsor_user_id: string | null;
  agent_assignee: string | null;
  dependency_count?: number;
};

type ProjectRow = { state: string; role: string };
type TransitionRow = { from_state: string | null; to_state: string; cause: string; actor: string; at: string };
type TimeoutRow = { reason: "pickup" | "review"; since: string };

type LabelRow = { id: string; project_id: string; name: string; color: WorkLabelColor };
type ItemLabelRow = LabelRow & { item_id: string };

const DEFAULT_RETURN_LIMIT = 3;
const CLAIM_LIMIT_MS = 30 * 60_000;
const PICKUP_LIMIT_MS = 24 * 60 * 60_000;
const REVIEW_LIMIT_MS = 24 * 60 * 60_000;
const MAX_DESCRIPTION_BYTES = 16 * 1024;
const MAX_DEPENDENCIES = 50;
const MAX_OPEN_ITEMS = 5000;
const SYSTEM_ACTOR = "system:work-sweep";
const FINAL: Record<string, true> = { done: true, cancelled: true };
const RETURN_REASONS: Record<string, true> = { review_failed: true, denied: true, gate_expired: true };

const itemSelect = `SELECT w.*,
  (SELECT COUNT(*) FROM work_deps d WHERE d.item_id = w.id) AS dependency_count
  FROM work_items w`;

function itemView(row: ItemRow, labels: WorkLabel[] = []): WorkItem {
  return {
    id: row.id,
    projectId: row.project_id,
    title: row.title,
    description: row.description,
    state: row.state as WorkState,
    priority: Number(row.priority),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    version: Number(row.version),
    claimHolder: row.claim_holder,
    claimNumber: Number(row.claim_number),
    claimUntil: row.claim_until,
    returns: Number(row.returns),
    parkedReason: row.parked_reason,
    cause: row.cause,
    clientItemId: row.client_item_id,
    dependencyCount: Number(row.dependency_count ?? 0),
    labels,
    sponsorUserId: row.sponsor_user_id,
    agentAssignee: row.agent_assignee,
  };
}

/** Load the project labels attached to a set of items without one query per row. */
async function labelsForItems(tx: Tx, itemIds: readonly string[]): Promise<Map<string, WorkLabel[]>> {
  const result = new Map<string, WorkLabel[]>();
  for (let start = 0; start < itemIds.length; start += 200) {
    const chunk = itemIds.slice(start, start + 200);
    const rows = await tx.all<ItemLabelRow>(
      `SELECT wil.item_id, l.id, l.project_id, l.name, l.color FROM work_item_labels wil
       JOIN work_labels l ON l.id = wil.label_id
       WHERE wil.item_id IN (${chunk.map(() => "?").join(", ")}) ORDER BY l.name, l.id`,
      ...chunk,
    );
    for (const row of rows) {
      const labels = result.get(row.item_id) ?? [];
      labels.push({ id: row.id, projectId: row.project_id, name: row.name, color: row.color });
      result.set(row.item_id, labels);
    }
  }
  return result;
}

async function itemViewWithLabels(tx: Tx, row: ItemRow): Promise<WorkItem> {
  const labels = await labelsForItems(tx, [row.id]);
  return itemView(row, labels.get(row.id) ?? []);
}


export type SubmissionRow = {
  item_id: string;
  output_kind: "report" | "external";
  output_ref: string;
  submitted_at: string;
  branch_prefix: string | null;
  repositories: string | null;
};

/**
 * The submissions with the branch rule of their session (session_branches, written at dispatch). The pull requests of
 * the session come from session_pull_requests (`submissionViews`). A submission of kind `external` (`record`) has no
 * session: its pull requests come from work_submission_pull_requests, and it has no branch rule.
 */
export const submissionSelect = `SELECT s.item_id, s.output_kind, s.output_ref, s.submitted_at, b.branch_prefix, b.repositories
  FROM work_submissions s LEFT JOIN session_branches b ON b.session_id = s.output_ref`;

function submissionView(row: SubmissionRow, pullRequests: SessionPullRequest[]): WorkSubmission {
  return {
    kind: row.output_kind,
    ref: row.output_ref,
    submittedAt: row.submitted_at,
    branch: row.output_kind !== "report" || row.branch_prefix === null
      ? null
      : { prefix: row.branch_prefix, repositories: JSON.parse(row.repositories ?? "[]") as string[] },
    pullRequests,
  };
}

/** The pull requests of the external submissions of the items, in the order the person gave them, by item. */
async function externalPullRequests(tx: Tx, itemIds: readonly string[]): Promise<Map<string, SessionPullRequest[]>> {
  const result = new Map<string, SessionPullRequest[]>();
  for (let start = 0; start < itemIds.length; start += 200) {
    const chunk = itemIds.slice(start, start + 200);
    const rows = await tx.all<{ item_id: string; repository: string; number: number | string; url: string }>(
      `SELECT item_id, repository, number, url FROM work_submission_pull_requests
       WHERE item_id IN (${chunk.map(() => "?").join(", ")}) ORDER BY item_id, position`,
      ...chunk,
    );
    for (const row of rows) {
      const list = result.get(row.item_id) ?? [];
      list.push({ url: row.url, repository: row.repository, number: Number(row.number), head: null, base: null, draft: null });
      result.set(row.item_id, list);
    }
  }
  return result;
}

/** The submissions by item, each with the pull requests of its session (or, for `external`, those the person gave). */
export async function submissionViews(tx: Tx, rows: readonly SubmissionRow[]): Promise<Map<string, WorkSubmission>> {
  const reports = rows.filter((row) => row.output_kind === "report");
  const externals = rows.filter((row) => row.output_kind === "external");
  const [bySession, byItem] = await Promise.all([
    pullRequestsBySession(tx, reports.map((row) => row.output_ref)),
    externals.length === 0 ? new Map<string, SessionPullRequest[]>() : externalPullRequests(tx, externals.map((row) => row.item_id)),
  ]);
  return new Map(rows.map((row) => [
    row.item_id,
    submissionView(row, (row.output_kind === "external" ? byItem.get(row.item_id) : bySession.get(row.output_ref)) ?? []),
  ]));
}

function validText(title: string, description: string): void {
  if (!title.trim()) throw new OrchestraError("invalid_input", "the title is required");
  if (looksLikeSecret(title) || looksLikeSecret(description)) throw new OrchestraError("secret_detected", "work text looks like a secret");
  if (Buffer.byteLength(description, "utf8") > MAX_DESCRIPTION_BYTES) {
    throw new OrchestraError("limit_reached", `a description is limited to ${MAX_DESCRIPTION_BYTES} bytes`);
  }
}

export interface WorkStoreOptions {
  now?: () => Date;
}

/** Work records and rules. Each mutation, its transition (when the state changes), and its audit row share one transaction. */
export class WorkStore {
  private readonly now: () => Date;

  constructor(readonly db: Db, options: WorkStoreOptions = {}) {
    this.now = options.now ?? (() => new Date());
  }

  private time(): string {
    return this.now().toISOString();
  }

  private async projectAccess(tx: Tx, caller: Caller, projectId: string, level: "read" | "write" | "admin"): Promise<ProjectRow> {
    const project = await tx.get<ProjectRow>(
      `SELECT p.state, m.role FROM projects p JOIN project_members m ON m.project_id = p.id
       WHERE p.id = ? AND p.tenant_id = ? AND m.user_id = ?`,
      projectId, caller.tenant, caller.id,
    );
    if (!project) throw new OrchestraError("not_found", "no such project");
    if (!allows(project.role as "owner" | "member" | "viewer", level)) {
      throw new OrchestraError("forbidden", level === "admin" ? "only an owner may change this setting" : "only a project member may change work");
    }
    if (level !== "read" && project.state !== "active") throw new OrchestraError("invalid_state", "the project is archived");
    return project;
  }

  private async itemAccess(tx: Tx, caller: Caller, itemId: string, level: "read" | "write"): Promise<ItemRow> {
    const row = await tx.get<ItemRow>(`${itemSelect} WHERE w.id = ?`, itemId);
    if (!row) throw new OrchestraError("not_found", "no such work item");
    await this.projectAccess(tx, caller, row.project_id, level);
    return row;
  }
  private validateLabel(name: string): void {
    if (!name.trim() || name.trim().length > 48 || /[\u0000-\u001f\u007f-\u009f]/.test(name)) {
      throw new OrchestraError("invalid_input", "a label name must be 1 to 48 characters without controls");
    }
    if (looksLikeSecret(name)) throw new OrchestraError("secret_detected", "label name looks like a secret");
  }

  private async validateMetadata(tx: Tx, projectId: string, input: {
    labelIds?: string[];
    sponsorUserId?: string | null;
    agentAssignee?: string | null;
  }): Promise<void> {
    if (input.labelIds !== undefined) {
      if (input.labelIds.length > 20 || new Set(input.labelIds).size !== input.labelIds.length || input.labelIds.some(looksLikeSecret)) {
        throw new OrchestraError("invalid_input", "labels must be unique and limited to 20");
      }
      if (input.labelIds.length > 0) {
        const found = await tx.all<{ id: string }>(
          `SELECT id FROM work_labels WHERE project_id = ? AND id IN (${input.labelIds.map(() => "?").join(", ")})`,
          projectId, ...input.labelIds,
        );
        if (found.length !== input.labelIds.length) throw new OrchestraError("invalid_input", "each label must belong to this project");
      }
    }
    if (input.sponsorUserId) {
      if (looksLikeSecret(input.sponsorUserId)) throw new OrchestraError("secret_detected", "sponsor id looks like a secret");
      const member = await tx.get<{ user_id: string }>(
        "SELECT user_id FROM project_members WHERE project_id = ? AND user_id = ?", projectId, input.sponsorUserId,
      );
      if (!member) throw new OrchestraError("invalid_input", "the sponsor must be a project member");
    }
    if (input.agentAssignee) {
      if (/[\u0000-\u001f\u007f-\u009f]/.test(input.agentAssignee)) throw new OrchestraError("invalid_input", "agent assignee has a control character");
      if (looksLikeSecret(input.agentAssignee)) throw new OrchestraError("secret_detected", "agent assignee looks like a secret");
    }
  }

  private async setItemLabels(tx: Tx, itemId: string, labelIds: readonly string[]): Promise<void> {
    await tx.run("DELETE FROM work_item_labels WHERE item_id = ?", itemId);
    for (const labelId of labelIds) await tx.run("INSERT INTO work_item_labels (item_id, label_id) VALUES (?, ?)", itemId, labelId);
  }

  async listLabels(caller: Caller, projectId: string): Promise<WorkLabel[]> {
    return this.db.tx(async (tx) => {
      await this.projectAccess(tx, caller, projectId, "read");
      const rows = await tx.all<LabelRow>("SELECT id, project_id, name, color FROM work_labels WHERE project_id = ? ORDER BY name, id", projectId);
      return rows.map((row) => ({ id: row.id, projectId: row.project_id, name: row.name, color: row.color }));
    });
  }

  async createLabel(caller: Caller, projectId: string, input: CreateWorkLabelBody): Promise<WorkLabel> {
    return this.db.tx(async (tx) => {
      await this.projectAccess(tx, caller, projectId, "write");
      this.validateLabel(input.name);
      const duplicate = await tx.get<{ id: string }>("SELECT id FROM work_labels WHERE project_id = ? AND name = ?", projectId, input.name);
      if (duplicate) throw new OrchestraError("conflict", "a project label already has that name");
      const label = { id: `wl_${crypto.randomUUID()}`, projectId, name: input.name.trim(), color: input.color };
      await tx.run("INSERT INTO work_labels (id, project_id, name, color) VALUES (?, ?, ?, ?)", label.id, projectId, label.name, label.color);
      await this.audit(tx, caller.id, "work_label.created", projectId, label.id, { color: label.color });
      return label;
    });
  }

  async updateLabel(caller: Caller, projectId: string, labelId: string, input: UpdateWorkLabelBody): Promise<WorkLabel> {
    return this.db.tx(async (tx) => {
      await this.projectAccess(tx, caller, projectId, "write");
      this.validateLabel(input.name);
      const existing = await tx.get<LabelRow>("SELECT id, project_id, name, color FROM work_labels WHERE project_id = ? AND id = ?", projectId, labelId);
      if (!existing) throw new OrchestraError("not_found", "no such project label");
      const duplicate = await tx.get<{ id: string }>("SELECT id FROM work_labels WHERE project_id = ? AND name = ? AND id <> ?", projectId, input.name, labelId);
      if (duplicate) throw new OrchestraError("conflict", "a project label already has that name");
      await tx.run("UPDATE work_labels SET name = ?, color = ? WHERE project_id = ? AND id = ?", input.name.trim(), input.color, projectId, labelId);
      await this.audit(tx, caller.id, "work_label.updated", projectId, labelId, { fields: "name,color" });
      return { id: labelId, projectId, name: input.name.trim(), color: input.color };
    });
  }

  async deleteLabel(caller: Caller, projectId: string, labelId: string): Promise<void> {
    await this.db.tx(async (tx) => {
      await this.projectAccess(tx, caller, projectId, "write");
      const existing = await tx.get<{ id: string }>("SELECT id FROM work_labels WHERE project_id = ? AND id = ?", projectId, labelId);
      if (!existing) throw new OrchestraError("not_found", "no such project label");
      await tx.run("DELETE FROM work_item_labels WHERE label_id = ?", labelId);
      await tx.run("DELETE FROM work_labels WHERE project_id = ? AND id = ?", projectId, labelId);
      await this.audit(tx, caller.id, "work_label.deleted", projectId, labelId);
    });
  }

  private auditStatement(
    actor: string,
    action: string,
    projectId: string,
    target: string | null,
    details: Record<string, string> = {},
  ): Statement {
    return {
      sql: `INSERT INTO audit (id, at, actor, action, result, project_id, target, details)
            VALUES (?, ?, ?, ?, 'ok', ?, ?, ?)`,
      params: [crypto.randomUUID(), this.time(), actor, action, projectId, target, JSON.stringify(details)],
    };
  }

  private async audit(
    tx: Tx,
    actor: string,
    action: string,
    projectId: string,
    target: string | null,
    details: Record<string, string> = {},
  ): Promise<void> {
    const { sql, params = [] } = this.auditStatement(actor, action, projectId, target, details);
    await tx.run(sql, ...params);
  }

  private async transition(
    tx: Tx,
    actor: string,
    row: ItemRow,
    to: WorkState,
    cause: string,
    options: { returns?: number; parkedReason?: string | null; claimHolder?: string | null; claimUntil?: string | null } = {},
    /** More writes of the same change: they go in the batch of the transition (one round trip on a remote store). */
    more: readonly Statement[] = [],
  ): Promise<ItemRow> {
    const at = this.time();
    const from = row.state;
    const claimHolder = options.claimHolder ?? null;
    const claimUntil = options.claimUntil ?? null;
    const parkedReason = options.parkedReason === undefined ? null : options.parkedReason;
    const returns = options.returns ?? Number(row.returns);
    const lastHolder = options.claimHolder ? options.claimHolder : row.last_claim_holder;
    // RETURNING *: the new row without a second read. A transition does not change the dependencies (dependency_count).
    const updated = await tx.get<ItemRow>(
      `UPDATE work_items SET state = ?, updated_at = ?, version = version + 1, claim_holder = ?, claim_until = ?,
       returns = ?, parked_reason = ?, cause = ?, last_claim_holder = ? WHERE id = ? AND version = ? RETURNING *`,
      to, at, claimHolder, claimUntil, returns, parkedReason, cause, lastHolder, row.id, row.version,
    );
    if (!updated) throw new OrchestraError("version_conflict", "the work item version changed");
    await tx.batch([
      {
        sql: `INSERT INTO work_transitions (id, item_id, "from", "to", cause, actor, at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
        params: [`${row.id}:${String(Number(row.version) + 1).padStart(16, "0")}`, row.id, from, to, cause, actor, at],
      },
      { sql: "DELETE FROM work_timeouts WHERE item_id = ?", params: [row.id] },
      this.auditStatement(actor, "work_item.moved", row.project_id, row.id, { from, to, cause }),
      ...more,
    ]);
    return { ...updated, dependency_count: row.dependency_count };
  }

  private async addTransition(
    tx: Tx,
    actor: string,
    itemId: string,
    from: string | null,
    to: WorkState,
    cause: string,
    at: string,
  ): Promise<void> {
    await tx.run(
      `INSERT INTO work_transitions (id, item_id, "from", "to", cause, actor, at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      `${itemId}:${String(1).padStart(16, "0")}`, itemId, from, to, cause, actor, at,
    );
  }

  private async dependencyIsOpen(tx: Tx, itemId: string): Promise<boolean> {
    const row = await tx.get<{ open: number }>(
      `SELECT 1 AS open FROM work_deps d JOIN work_items dep ON dep.id = d.depends_on_id
       WHERE d.item_id = ? AND dep.state <> 'done' LIMIT 1`, itemId,
    );
    return row !== null;
  }

  async create(caller: Caller, projectId: string, input: CreateWorkItemBody): Promise<WorkItem> {
    return this.createWithSession(caller, projectId, input, null, input.state ?? "proposed");
  }

  async createForSession(
    caller: Caller,
    projectId: string,
    input: CreateWorkItemBody,
    sessionId: string,
    status: "proposed" | "in_work",
  ): Promise<WorkItem | WorkClaimed> {
    return this.createWithSession(caller, projectId, input, sessionId, status);
  }

  private createWithSession(caller: Caller, projectId: string, input: CreateWorkItemBody, sessionId: null, status: "proposed" | "ready"): Promise<WorkItem>;
  private createWithSession(caller: Caller, projectId: string, input: CreateWorkItemBody, sessionId: string, status: "proposed"): Promise<WorkItem>;
  private createWithSession(caller: Caller, projectId: string, input: CreateWorkItemBody, sessionId: string, status: "in_work"): Promise<WorkItem | WorkClaimed>;
  private createWithSession(caller: Caller, projectId: string, input: CreateWorkItemBody, sessionId: string, status: "proposed" | "in_work"): Promise<WorkItem | WorkClaimed>;
  private async createWithSession(
    caller: Caller,
    projectId: string,
    input: CreateWorkItemBody,
    sessionId: string | null,
    status: "proposed" | "ready" | "in_work",
  ): Promise<WorkItem | WorkClaimed> {
    return this.db.tx(async (tx) => {
      await this.projectAccess(tx, caller, projectId, "write");
      const existing = await tx.get<ItemRow>(`${itemSelect} WHERE w.project_id = ? AND w.client_item_id = ?`, projectId, input.clientItemId);
      if (existing) return itemViewWithLabels(tx, existing);
      await this.validateMetadata(tx, projectId, input);
      const dependencyIds = [...new Set(input.dependencies)];
      if (dependencyIds.length > MAX_DEPENDENCIES) throw new OrchestraError("limit_reached", "an item may have at most 50 dependencies");
      const openCount = await tx.get<{ n: number }>(
        "SELECT COUNT(*) AS n FROM work_items WHERE project_id = ? AND state NOT IN ('done', 'cancelled')", projectId,
      );
      if (Number(openCount?.n ?? 0) >= MAX_OPEN_ITEMS) throw new OrchestraError("limit_reached", "the project has reached its open work item limit");
      for (const dependencyId of dependencyIds) {
        const dependency = await tx.get<{ project_id: string; state: string }>("SELECT project_id, state FROM work_items WHERE id = ?", dependencyId);
        if (!dependency) throw new OrchestraError("not_found", "no such dependency");
        if (dependency.project_id !== projectId) throw new OrchestraError("cross_project", "dependencies must belong to this project");
        if (FINAL[dependency.state]) throw new OrchestraError("invalid_state", "a dependency cannot refer to a final item");
      }

      const inWork = status === "in_work" && sessionId !== null;
      const initialState: WorkState = inWork ? "in_work" : status === "ready" ? "ready" : "proposed";
      const cause = inWork ? "claimed" : "created";
      const claimUntil = inWork ? new Date(this.now().getTime() + CLAIM_LIMIT_MS).toISOString() : null;
      const claimHolder = inWork ? sessionId : null;
      const claimNumber = inWork ? 1 : 0;
      const id = `wi_${crypto.randomUUID()}`;
      const at = this.time();
      const inserted = await tx.get<{ id: string }>(
        `INSERT INTO work_items (id, project_id, title, description, state, priority, created_at, updated_at, version,
         claim_holder, claim_number, claim_until, returns, parked_reason, cause, client_item_id, last_claim_holder,
         sponsor_user_id, agent_assignee)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, 0, NULL, ?, ?, ?, ?, ?)
         ON CONFLICT (project_id, client_item_id) DO NOTHING RETURNING id`,
        id, projectId, input.title, input.description, initialState, input.priority, at, at,
        claimHolder, claimNumber, claimUntil, cause, input.clientItemId, claimHolder, input.sponsorUserId ?? null, input.agentAssignee ?? null,
      );
      if (!inserted) {
        const duplicate = await tx.get<ItemRow>(`${itemSelect} WHERE w.project_id = ? AND w.client_item_id = ?`, projectId, input.clientItemId);
        if (duplicate) return itemViewWithLabels(tx, duplicate);
        throw new OrchestraError("conflict", "the work item could not be created");
      }
      for (const dependencyId of dependencyIds) {
        await tx.run("INSERT INTO work_deps (item_id, depends_on_id) VALUES (?, ?)", id, dependencyId);
      }
      if (input.labelIds !== undefined) await this.setItemLabels(tx, id, input.labelIds);
      await this.addTransition(tx, caller.id, id, null, initialState, cause, at);
      await tx.run("INSERT INTO work_dispatch_requesters (item_id, user_id, updated_at) VALUES (?, ?, ?)", id, caller.id, at);
      await this.audit(tx, caller.id, "work_item.created", projectId, id, { cause: "created" });
      if (inWork) {
        await this.audit(tx, caller.id, "work_item.claimed", projectId, id, { sessionId: sessionId!, claimNumber: "1" });
      }
      if (sessionId) {
        await tx.run(
          `INSERT INTO agent_work_links (project_id, item_id, person_id, session_id, linked_at)
           VALUES (?, ?, ?, ?, ?) ON CONFLICT (session_id, item_id) DO NOTHING`,
          projectId, id, caller.id, sessionId, at,
        );
      }
      const item = await itemViewWithLabels(tx, (await tx.get<ItemRow>(`${itemSelect} WHERE w.id = ?`, id))!);
      if (inWork) return { item, claimNumber, claimUntil: claimUntil! };
      return item;
    });
  }

  /** Create or reuse an item whose initial state is in_work, without an Orchestra claim. */
  async createSessionItem(caller: Caller, projectId: string, input: { clientItemId: string; prompt: string; sandboxName: string; title?: string }): Promise<WorkItem> {
    return this.db.tx(async (tx) => {
      await this.projectAccess(tx, caller, projectId, "write");
      const existing = await tx.get<ItemRow>(`${itemSelect} WHERE w.project_id = ? AND w.client_item_id = ?`, projectId, input.clientItemId);
      if (existing) return itemViewWithLabels(tx, existing);
      const title = input.title ?? sessionWorkItemTitle(input.prompt, input.sandboxName);
      validText(title, input.prompt);
      const openCount = await tx.get<{ n: number }>(
        "SELECT COUNT(*) AS n FROM work_items WHERE project_id = ? AND state NOT IN ('done', 'cancelled')", projectId,
      );
      if (Number(openCount?.n ?? 0) >= MAX_OPEN_ITEMS) throw new OrchestraError("limit_reached", "the project has reached its open work item limit");
      const id = `wi_${crypto.randomUUID()}`;
      const at = this.time();
      const inserted = await tx.get<{ id: string }>(
        `INSERT INTO work_items (id, project_id, title, description, state, priority, created_at, updated_at, version,
         claim_holder, claim_number, claim_until, returns, parked_reason, cause, client_item_id, last_claim_holder)
         VALUES (?, ?, ?, ?, 'in_work', 0, ?, ?, 1, NULL, 0, NULL, 0, NULL, 'session_created', ?, NULL)
         ON CONFLICT (project_id, client_item_id) DO NOTHING RETURNING id`,
        id, projectId, title, input.prompt, at, at, input.clientItemId,
      );
      if (!inserted) {
        const duplicate = await tx.get<ItemRow>(`${itemSelect} WHERE w.project_id = ? AND w.client_item_id = ?`, projectId, input.clientItemId);
        if (duplicate) return itemViewWithLabels(tx, duplicate);
        throw new OrchestraError("conflict", "the work item could not be created");
      }
      await this.addTransition(tx, caller.id, id, null, "in_work", "session_created", at);
      await this.audit(tx, caller.id, "work_item.created", projectId, id, { cause: "session_created" });
      return itemViewWithLabels(tx, (await tx.get<ItemRow>(`${itemSelect} WHERE w.id = ?`, id))!);
    });
  }

  /** Explicitly move linked, unclaimed person-session work to review. */
  async reviewLinkedSession(caller: Caller, itemId: string, expectedVersion: number): Promise<WorkItem> {
    return this.db.tx(async (tx) => {
      const row = await this.itemAccess(tx, caller, itemId, "write");
      if (Number(row.version) !== expectedVersion) throw new OrchestraError("version_conflict", "the work item version changed");
      if ((row.state !== "ready" && row.state !== "in_work") || row.claim_holder !== null) {
        throw new OrchestraError("invalid_transition", "only unclaimed linked work can move to review");
      }
      const linked = await tx.get<{ present: number }>("SELECT 1 AS present FROM work_sessions WHERE item_id = ? LIMIT 1", itemId);
      if (!linked) throw new OrchestraError("invalid_transition", "the work item has no linked person session");
      return itemViewWithLabels(tx, await this.transition(tx, caller.id, row, "in_review", "person_reviewed_session"));
    });
  }

  /** Submit a held dispatch session with a recorded pull request; settle its dispatch in the same transaction. */
  async submitHeldDispatch(
    caller: Caller,
    projectId: string,
    itemId: string,
    expectedVersion: number,
    settle: (tx: Tx, dispatchId: string, sessionId: string) => Promise<void>,
  ): Promise<WorkItem> {
    return this.db.tx(async (tx) => {
      const row = await this.itemAccess(tx, caller, itemId, "write");
      if (row.project_id !== projectId) throw new OrchestraError("not_found", "no such work item");
      if (Number(row.version) !== expectedVersion) throw new OrchestraError("version_conflict", "the work item version changed");
      if (row.state !== "ready" || row.claim_holder !== null) {
        throw new OrchestraError("invalid_transition", "only a ready, unclaimed item can be submitted from a held dispatch");
      }
      const dispatch = await tx.get<{ id: string; session_id: string }>(
        `SELECT d.id, d.session_id FROM dispatches d
         WHERE d.project_id = ? AND d.item_id = ? AND d.state = 'held' AND d.session_id IS NOT NULL
           AND EXISTS (SELECT 1 FROM session_pull_requests p WHERE p.session_id = d.session_id)
         ORDER BY d.updated_at DESC, d.id DESC LIMIT 1`,
        projectId, itemId,
      );
      if (!dispatch) throw new OrchestraError("invalid_transition", "the held dispatch session has no recorded pull request");
      const submitted = await this.transition(tx, caller.id, row, "in_review", "submitted");
      await tx.run(
        `INSERT INTO work_submissions (item_id, output_kind, output_ref, submitted_at) VALUES (?, 'report', ?, ?)
         ON CONFLICT (item_id) DO UPDATE SET output_kind = excluded.output_kind, output_ref = excluded.output_ref, submitted_at = excluded.submitted_at`,
        itemId, dispatch.session_id, this.time(),
      );
      await settle(tx, dispatch.id, dispatch.session_id);
      return itemViewWithLabels(tx, submitted);
    });
  }

  async get(caller: Caller, projectId: string, itemId: string): Promise<WorkItemDetail> {
    return this.db.tx(async (tx) => {
      const row = await this.itemAccess(tx, caller, itemId, "read");
      if (row.project_id !== projectId) throw new OrchestraError("not_found", "no such work item");
      const [dependencies, transitions, submission, labels] = await Promise.all([
        tx.all<{ depends_on_id: string }>("SELECT depends_on_id FROM work_deps WHERE item_id = ? ORDER BY depends_on_id", itemId),
        tx.all<TransitionRow>(`SELECT "from" AS from_state, "to" AS to_state, cause, actor, at FROM work_transitions WHERE item_id = ? ORDER BY at, id`, itemId),
        tx.get<SubmissionRow>(`${submissionSelect} WHERE s.item_id = ?`, itemId),
        labelsForItems(tx, [itemId]),
      ]);
      const claim = row.state === "in_work" && row.claim_holder && row.claim_until
        ? { holder: row.claim_holder, number: Number(row.claim_number), until: row.claim_until }
        : null;
      return {
        ...itemView(row, labels.get(itemId) ?? []),
        dependencies: dependencies.map((dependency) => dependency.depends_on_id),
        claim,
        submission: submission ? (await submissionViews(tx, [submission])).get(submission.item_id) ?? null : null,
        transitions: transitions.map((transition) => ({
          from: transition.from_state as WorkState | null,
          to: transition.to_state as WorkState,
          cause: transition.cause,
          actor: transition.actor,
          at: transition.at,
        })),
      };
    });
  }

  async list(caller: Caller, projectId: string, state?: WorkState): Promise<WorkItem[]> {
    return this.db.tx(async (tx) => {
      await this.projectAccess(tx, caller, projectId, "read");
      const rows = state
        ? await tx.all<ItemRow>(`${itemSelect} WHERE w.project_id = ? AND w.state = ? ORDER BY w.created_at, w.id`, projectId, state)
        : await tx.all<ItemRow>(`${itemSelect} WHERE w.project_id = ? ORDER BY w.created_at, w.id`, projectId);
      const [submissions, labels] = await Promise.all([
        submissionViews(tx, await tx.all<SubmissionRow>(
          `${submissionSelect} JOIN work_items w ON w.id = s.item_id WHERE w.project_id = ?`, projectId,
        )),
        labelsForItems(tx, rows.map((row) => row.id)),
      ]);
      return rows.map((row) => ({ ...itemView(row, labels.get(row.id) ?? []), submission: submissions.get(row.id) ?? null }));
    });
  }

  async update(caller: Caller, itemId: string, input: UpdateWorkItemBody): Promise<WorkItem> {
    return this.db.tx(async (tx) => {
      const row = await this.itemAccess(tx, caller, itemId, "write");
      if (FINAL[row.state]) throw new OrchestraError("invalid_state", "a final work item cannot change");
      if (Number(row.version) !== input.expectedVersion) throw new OrchestraError("version_conflict", "the work item version changed");
      validText(input.title, input.description);
      await this.validateMetadata(tx, row.project_id, input);
      const sponsorUserId = input.sponsorUserId === undefined ? row.sponsor_user_id : input.sponsorUserId;
      const agentAssignee = input.agentAssignee === undefined ? row.agent_assignee : input.agentAssignee;
      const at = this.time();
      const updated = await tx.get<{ version: number }>(
        "UPDATE work_items SET title = ?, description = ?, priority = ?, sponsor_user_id = ?, agent_assignee = ?, updated_at = ?, version = version + 1 WHERE id = ? AND version = ? RETURNING version",
        input.title, input.description, input.priority, sponsorUserId, agentAssignee, at, itemId, input.expectedVersion,
      );
      if (!updated) throw new OrchestraError("version_conflict", "the work item version changed");
      if (input.labelIds !== undefined) await this.setItemLabels(tx, itemId, input.labelIds);
      const fields = ["title", "description", "priority"];
      if (input.labelIds !== undefined) fields.push("labels");
      if (input.sponsorUserId !== undefined) fields.push("sponsor");
      if (input.agentAssignee !== undefined) fields.push("agentAssignee");
      await this.audit(tx, caller.id, "work_item.updated", row.project_id, itemId, { fields: fields.join(",") });
      return itemViewWithLabels(tx, (await tx.get<ItemRow>(`${itemSelect} WHERE w.id = ?`, itemId))!);
    });
  }

  /** Moves a proposed item to ready. `cause` says who promoted it (see `PROMOTE_CAUSES` in the contract). */
  async promote(caller: Caller, itemId: string, expectedVersion: number, cause: PromoteCause): Promise<WorkItem> {
    return this.db.tx(async (tx) => {
      const row = await this.itemAccess(tx, caller, itemId, "write");
      if (Number(row.version) !== expectedVersion) throw new OrchestraError("version_conflict", "the work item version changed");
      if (row.state !== "proposed") throw new OrchestraError("invalid_transition", "only a proposed item can be promoted");
      const promoted = await this.transition(tx, caller.id, row, "ready", cause, { returns: 0, parkedReason: null });
      await tx.run("INSERT INTO work_dispatch_requesters (item_id, user_id, updated_at) VALUES (?, ?, ?) ON CONFLICT (item_id) DO UPDATE SET user_id = excluded.user_id, updated_at = excluded.updated_at", row.id, caller.id, this.time());
      return itemViewWithLabels(tx, promoted);
    });
  }

  async cancel(caller: Caller, itemId: string, expectedVersion: number, reason: string): Promise<WorkItem> {
    return this.db.tx(async (tx) => {
      const row = await this.itemAccess(tx, caller, itemId, "write");
      if (Number(row.version) !== expectedVersion) throw new OrchestraError("version_conflict", "the work item version changed");
      if (FINAL[row.state]) throw new OrchestraError("invalid_transition", "a final work item cannot be cancelled");
      const cancelled = await this.transition(tx, caller.id, row, "cancelled", reason);
      const dispatch = await tx.get<{ id: string; state: string; session_id: string | null }>(
        "SELECT id, state, session_id FROM dispatches WHERE item_id = ? AND state <> 'settled'", itemId,
      );
      if (dispatch) {
        const at = this.time();
        await tx.run("UPDATE dispatches SET state = 'settled', result = 'cancelled', next_at = NULL, claim_number = NULL, updated_at = ?, version = version + 1 WHERE id = ?", at, dispatch.id);
        await tx.run(
          `INSERT INTO dispatch_transitions (id, dispatch_id, "from", "to", cause, actor, at) VALUES (?, ?, ?, 'settled', 'item_cancelled', ?, ?)`,
          crypto.randomUUID(), dispatch.id, dispatch.state, caller.id, at,
        );
        await tx.run("UPDATE dispatch_runs SET end_code = 'stop_requested' WHERE dispatch_id = ? AND ended_at IS NULL", dispatch.id);
        await this.audit(tx, caller.id, "dispatch.moved", row.project_id, dispatch.id, { from: dispatch.state, to: "settled", result: "cancelled" });
      }
      return itemViewWithLabels(tx, cancelled);
    });
  }

  /** Refuses (404) an item that is not in the project of the URL. The project of an item never changes. */
  async inProject(projectId: string, itemId: string): Promise<void> {
    const row = await this.db.tx((tx) => tx.get<{ project_id: string }>("SELECT project_id FROM work_items WHERE id = ?", itemId));
    if (row && row.project_id !== projectId) throw new OrchestraError("not_found", "no such work item");
  }

  async addDependency(caller: Caller, itemId: string, dependsOnId: string): Promise<WorkItem> {
    return this.db.tx(async (tx) => {
      const row = await this.itemAccess(tx, caller, itemId, "write");
      if (FINAL[row.state]) throw new OrchestraError("invalid_state", "a final work item cannot change");
      const dependency = await tx.get<{ project_id: string; state: string }>("SELECT project_id, state FROM work_items WHERE id = ?", dependsOnId);
      if (!dependency) throw new OrchestraError("not_found", "no such dependency");
      if (dependency.project_id !== row.project_id) throw new OrchestraError("cross_project", "dependencies must belong to this project");
      const existing = await tx.get<{ present: number }>("SELECT 1 AS present FROM work_deps WHERE item_id = ? AND depends_on_id = ?", itemId, dependsOnId);
      if (existing) return itemViewWithLabels(tx, row);
      if (FINAL[dependency.state]) throw new OrchestraError("invalid_state", "a dependency cannot refer to a final item");
      const count = await tx.get<{ n: number }>("SELECT COUNT(*) AS n FROM work_deps WHERE item_id = ?", itemId);
      if (Number(count?.n ?? 0) >= MAX_DEPENDENCIES) throw new OrchestraError("limit_reached", "an item may have at most 50 dependencies");
      const edges = await tx.all<{ item_id: string; depends_on_id: string }>(
        `SELECT d.item_id, d.depends_on_id FROM work_deps d JOIN work_items i ON i.id = d.item_id WHERE i.project_id = ?`, row.project_id,
      );
      const graph = new Map<string, string[]>();
      for (const edge of edges) graph.set(edge.item_id, [...(graph.get(edge.item_id) ?? []), edge.depends_on_id]);
      const pending = [dependsOnId];
      const seen = new Set<string>();
      while (pending.length) {
        const current = pending.pop()!;
        if (current === itemId) throw new OrchestraError("cycle_detected", "the dependency would create a cycle");
        if (seen.has(current)) continue;
        seen.add(current);
        pending.push(...(graph.get(current) ?? []));
      }
      await tx.run("INSERT INTO work_deps (item_id, depends_on_id) VALUES (?, ?)", itemId, dependsOnId);
      await this.audit(tx, caller.id, "work_item_dependency.added", row.project_id, itemId, { dependsOnId });
      return itemViewWithLabels(tx, (await tx.get<ItemRow>(`${itemSelect} WHERE w.id = ?`, itemId))!);
    });
  }

  async removeDependency(caller: Caller, itemId: string, dependsOnId: string): Promise<WorkItem> {
    return this.db.tx(async (tx) => {
      const row = await this.itemAccess(tx, caller, itemId, "write");
      if (FINAL[row.state]) throw new OrchestraError("invalid_state", "a final work item cannot change");
      const result = await tx.get<{ present: number }>("SELECT 1 AS present FROM work_deps WHERE item_id = ? AND depends_on_id = ?", itemId, dependsOnId);
      if (!result) return itemViewWithLabels(tx, row);
      await tx.run("DELETE FROM work_deps WHERE item_id = ? AND depends_on_id = ?", itemId, dependsOnId);
      await this.audit(tx, caller.id, "work_item_dependency.removed", row.project_id, itemId, { dependsOnId });
      return itemViewWithLabels(tx, (await tx.get<ItemRow>(`${itemSelect} WHERE w.id = ?`, itemId))!);
    });
  }

  async next(caller: Caller, projectId: string, count: number): Promise<WorkItem[]> {
    if (!Number.isInteger(count) || count < 1 || count > 100) throw new OrchestraError("invalid_input", "count must be between 1 and 100");
    return this.db.tx(async (tx) => {
      await this.projectAccess(tx, caller, projectId, "read");
      const rows = await tx.all<ItemRow>(
        `${itemSelect} WHERE w.project_id = ? AND w.state = 'ready' AND NOT EXISTS (
           SELECT 1 FROM work_deps d JOIN work_items dep ON dep.id = d.depends_on_id
           WHERE d.item_id = w.id AND dep.state <> 'done'
         ) ORDER BY w.priority, w.created_at, w.id LIMIT ?`,
        projectId, count,
      );
      const labels = await labelsForItems(tx, rows.map((row) => row.id));
      return rows.map((row) => itemView(row, labels.get(row.id) ?? []));
    });
  }

  async claim(caller: Caller, itemId: string, input: ClaimWorkItemBody): Promise<WorkClaimed> {
    return this.db.tx(async (tx) => {
      const row = await this.itemAccess(tx, caller, itemId, "write");
      if (row.state === "in_work") throw new OrchestraError("already_claimed", "the item already has a claim");
      if (row.state !== "ready") throw new OrchestraError("invalid_transition", "only a ready item can be claimed");
      if (Number(row.version) !== input.expectedVersion) throw new OrchestraError("version_conflict", "the work item version changed");
      if (await this.dependencyIsOpen(tx, itemId)) throw new OrchestraError("dependency_open", "the item has an open dependency");
      const claimUntil = new Date(this.now().getTime() + CLAIM_LIMIT_MS).toISOString();
      await this.transition(tx, caller.id, row, "in_work", "claimed", { claimHolder: input.sessionId, claimUntil });
      await tx.run("UPDATE work_items SET claim_number = ?, last_claim_holder = ? WHERE id = ?", Number(row.claim_number) + 1, input.sessionId, itemId);
      await this.audit(tx, caller.id, "work_item.claimed", row.project_id, itemId, { sessionId: input.sessionId, claimNumber: String(Number(row.claim_number) + 1) });
      const item = await itemViewWithLabels(tx, (await tx.get<ItemRow>(`${itemSelect} WHERE w.id = ?`, itemId))!);
      return { item, claimNumber: Number(row.claim_number) + 1, claimUntil };
    });
  }
  async claimForDispatch(itemId: string, sessionId: string): Promise<WorkClaimed> {
    return this.db.tx(async (tx) => {
      // One read: the item, the state of its project and whether a dependency is open.
      const row = await tx.get<ItemRow & { project_state: string | null; open_dependency: number }>(
        `SELECT w.*, (SELECT COUNT(*) FROM work_deps d WHERE d.item_id = w.id) AS dependency_count,
           (SELECT state FROM projects p WHERE p.id = w.project_id) AS project_state,
           EXISTS (SELECT 1 FROM work_deps d JOIN work_items dep ON dep.id = d.depends_on_id
                   WHERE d.item_id = w.id AND dep.state <> 'done') AS open_dependency
         FROM work_items w WHERE w.id = ?`, itemId,
      );
      if (!row) throw new OrchestraError("not_found", "no such work item");
      if (row.project_state !== "active") throw new OrchestraError("invalid_state", "the project is archived");
      if (row.state === "in_work") {
        if (row.claim_holder === sessionId && row.claim_until && Date.parse(row.claim_until) > this.now().getTime()) {
          return { item: await itemViewWithLabels(tx, row), claimNumber: Number(row.claim_number), claimUntil: row.claim_until };
        }
        throw new OrchestraError("already_claimed", "the item already has a claim");
      }
      if (Number(row.open_dependency)) throw new OrchestraError("dependency_open", "the item has an open dependency");
      const claimUntil = new Date(this.now().getTime() + CLAIM_LIMIT_MS).toISOString();
      const actor = "system:orchestra-dispatch";
      const claimNumber = Number(row.claim_number) + 1;
      // The transition sets last_claim_holder; the claim number and its audit row go in the batch of the transition.
      const claimed = await this.transition(tx, actor, row, "in_work", "claimed", { claimHolder: sessionId, claimUntil }, [
        { sql: "UPDATE work_items SET claim_number = ? WHERE id = ?", params: [claimNumber, itemId] },
        this.auditStatement(actor, "work_item.claimed", row.project_id, itemId, { sessionId, claimNumber: String(claimNumber) }),
      ]);
      return { item: await itemViewWithLabels(tx, { ...claimed, claim_number: claimNumber }), claimNumber, claimUntil };
    });
  }

  private async requireDispatchClaim(
    tx: Tx,
    itemId: string,
    sessionId: string,
    claimNumber: number,
    allowExpired = false,
    cached?: ItemRow,
  ): Promise<ItemRow> {
    const row = cached ?? await tx.get<ItemRow>(`${itemSelect} WHERE w.id = ?`, itemId);
    if (!row) throw new OrchestraError("not_found", "no such work item");
    if (row.state !== "in_work" || row.claim_holder !== sessionId || Number(row.claim_number) !== claimNumber || !row.claim_until || (!allowExpired && Date.parse(row.claim_until) <= this.now().getTime())) {
      throw new OrchestraError("claim_lost", "the dispatch no longer holds the claim");
    }
    return row;
  }

  async renewForDispatch(itemId: string, sessionId: string, claimNumber: number): Promise<void> {
    await this.db.tx(async (tx) => {
      const row = await this.requireDispatchClaim(tx, itemId, sessionId, claimNumber);
      const claimUntil = new Date(this.now().getTime() + CLAIM_LIMIT_MS).toISOString();
      await tx.batch([
        { sql: "UPDATE work_items SET claim_until = ?, updated_at = ? WHERE id = ?", params: [claimUntil, this.time(), itemId] },
        this.auditStatement("system:orchestra-dispatch", "work_claim.renewed", row.project_id, itemId, { claimNumber: String(claimNumber) }),
      ]);
    });
  }

  async releaseForDispatch(itemId: string, sessionId: string, claimNumber: number, afterRelease?: (tx: Tx) => Promise<void>): Promise<void> {
    await this.db.tx(async (tx) => {
      const current = await tx.get<ItemRow>(`${itemSelect} WHERE w.id = ?`, itemId);
      if (!current) throw new OrchestraError("not_found", "no such work item");
      if (current.state === "ready" && current.last_claim_holder === sessionId && Number(current.claim_number) === claimNumber) {
        await afterRelease?.(tx);
        return;
      }
      const row = await this.requireDispatchClaim(tx, itemId, sessionId, claimNumber, true, current);
      await this.transition(tx, "system:orchestra-dispatch", row, "ready", "claim_released");
      await afterRelease?.(tx);
    });
  }

  async submitForDispatch(itemId: string, sessionId: string, claimNumber: number, afterSubmit?: (tx: Tx) => Promise<void>): Promise<void> {
    await this.db.tx(async (tx) => {
      const row = await this.requireDispatchClaim(tx, itemId, sessionId, claimNumber);
      await this.transition(tx, "system:orchestra-dispatch", row, "in_review", "submitted");
      await tx.run(
        `INSERT INTO work_submissions (item_id, output_kind, output_ref, submitted_at) VALUES (?, 'report', ?, ?)
         ON CONFLICT (item_id) DO UPDATE SET output_kind = excluded.output_kind, output_ref = excluded.output_ref, submitted_at = excluded.submitted_at`,
        itemId, sessionId, this.time(),
      );
      await afterSubmit?.(tx);
    });
  }

  private async requireClaim(
    tx: Tx,
    caller: Caller,
    itemId: string,
    input: ClaimActionBody,
  ): Promise<ItemRow> {
    const row = await this.itemAccess(tx, caller, itemId, "write");
    if (row.state !== "in_work" || !row.claim_holder) {
      if (row.state === "ready") throw new OrchestraError("claim_lost", "the claim is no longer active");
      throw new OrchestraError("invalid_transition", "the item has no active claim");
    }
    if (Number(row.claim_number) !== input.claimNumber || !row.claim_until || Date.parse(row.claim_until) <= this.now().getTime()) {
      throw new OrchestraError("claim_lost", "the claim is no longer active");
    }
    if (row.claim_holder !== input.sessionId) throw new OrchestraError("forbidden", "the session does not hold this claim");
    return row;
  }

  async renew(caller: Caller, itemId: string, input: ClaimActionBody): Promise<{ claimUntil: string }> {
    return this.db.tx(async (tx) => {
      const row = await this.requireClaim(tx, caller, itemId, input);
      const claimUntil = new Date(this.now().getTime() + CLAIM_LIMIT_MS).toISOString();
      await tx.run("UPDATE work_items SET claim_until = ?, updated_at = ? WHERE id = ?", claimUntil, this.time(), itemId);
      await this.audit(tx, caller.id, "work_claim.renewed", row.project_id, itemId, { claimNumber: String(input.claimNumber) });
      return { claimUntil };
    });
  }

  async release(caller: Caller, itemId: string, input: ClaimActionBody): Promise<WorkItem> {
    return this.db.tx(async (tx) => {
      const row = await this.requireClaim(tx, caller, itemId, input);
      return itemViewWithLabels(tx, await this.transition(tx, caller.id, row, "ready", "claim_released"));
    });
  }

  async submit(caller: Caller, itemId: string, input: ClaimActionBody): Promise<WorkItem> {
    return this.db.tx(async (tx) => {
      const row = await this.requireClaim(tx, caller, itemId, input);
      const submitted = await this.transition(tx, caller.id, row, "in_review", "submitted");
      return itemViewWithLabels(tx, submitted);
    });
  }

  async complete(caller: Caller, itemId: string, expectedVersion: number): Promise<WorkItem> {
    return this.db.tx(async (tx) => {
      const row = await this.itemAccess(tx, caller, itemId, "write");
      if (Number(row.version) !== expectedVersion) throw new OrchestraError("version_conflict", "the work item version changed");
      if (row.state !== "in_review") throw new OrchestraError("invalid_transition", "only an item in review can be completed");
      if (row.last_claim_holder === caller.id) throw new OrchestraError("self_complete", "the claiming session cannot complete its own item");
      return itemViewWithLabels(tx, await this.transition(tx, caller.id, row, "done", "completed"));
    });
  }

  /**
   * Records work done outside Orchestra: the item moves to `done` (cause `recorded`) with a submission of kind
   * `external` (the caller and the pull requests they gave). From proposed, ready or in_review, and from in_work when no
   * claim is live; not while a dispatch of the item is open. `note`: a comment on the item by the caller. Dependents
   * unblock as after `complete` (a dependency is open until it is `done`).
   */
  async record(caller: Caller, itemId: string, input: RecordWorkItemBody): Promise<WorkItem> {
    const pullRequests: { repository: string; number: number; url: string }[] = [];
    for (const value of input.pullRequests) {
      const parsed = parseGitHubPullRequestUrl(value.trim());
      if (!parsed) throw new OrchestraError("invalid_input", "a pull request is not a GitHub pull request address");
      if (!pullRequests.some((known) => known.repository.toLowerCase() === parsed.repository.toLowerCase() && known.number === parsed.number)) {
        pullRequests.push(parsed);
      }
    }
    if (pullRequests.length === 0) throw new OrchestraError("invalid_input", "at least one pull request is required");
    const note = input.note?.trim() ?? "";
    if (note && looksLikeSecret(note)) throw new OrchestraError("secret_detected", "the note looks like a secret");
    return this.db.tx(async (tx) => {
      const row = await this.itemAccess(tx, caller, itemId, "write");
      if (Number(row.version) !== input.expectedVersion) throw new OrchestraError("version_conflict", "the work item version changed");
      if (FINAL[row.state]) throw new OrchestraError("invalid_transition", "a final work item cannot be recorded");
      const liveClaim = row.state === "in_work" && row.claim_holder !== null && row.claim_until !== null && Date.parse(row.claim_until) > this.now().getTime();
      if (liveClaim) throw new OrchestraError("invalid_transition", "the item has a live claim");
      const dispatch = await tx.get<{ id: string }>("SELECT id FROM dispatches WHERE item_id = ? AND state <> 'settled' LIMIT 1", itemId);
      if (dispatch) throw new OrchestraError("invalid_transition", "the item has an open dispatch; cancel it first");
      const at = this.time();
      const more: Statement[] = [
        {
          sql: `INSERT INTO work_submissions (item_id, output_kind, output_ref, submitted_at) VALUES (?, 'external', ?, ?)
                ON CONFLICT (item_id) DO UPDATE SET output_kind = excluded.output_kind, output_ref = excluded.output_ref, submitted_at = excluded.submitted_at`,
          params: [itemId, caller.id, at],
        },
        { sql: "DELETE FROM work_submission_pull_requests WHERE item_id = ?", params: [itemId] },
        ...pullRequests.map((pullRequest, position): Statement => ({
          sql: "INSERT INTO work_submission_pull_requests (item_id, position, repository, number, url) VALUES (?, ?, ?, ?, ?)",
          params: [itemId, position, pullRequest.repository, pullRequest.number, pullRequest.url],
        })),
        this.auditStatement(caller.id, "work_item.recorded", row.project_id, itemId, {
          pullRequests: String(pullRequests.length), ...(note ? { note: "yes" } : {}),
        }),
      ];
      if (note) {
        // A comment by the person, with no session (`session_id` is empty); the item ID keeps the client ID unique.
        const commentId = `wcm_${crypto.randomUUID().replaceAll("-", "")}`;
        more.push(
          {
            sql: `INSERT INTO work_comments (id, project_id, item_id, user_id, session_id, client_id, text, created_at)
                  VALUES (?, ?, ?, ?, '', ?, ?, ?)`,
            params: [commentId, row.project_id, itemId, caller.id, `record:${itemId}`, note, at],
          },
          this.auditStatement(caller.id, "work_comment.added", row.project_id, commentId, { itemId, sessionId: "", clientId: `record:${itemId}` }),
        );
      }
      // From in_work (no live claim) the claim fields are cleared by the transition.
      return itemViewWithLabels(tx, await this.transition(tx, caller.id, row, "done", "recorded", { parkedReason: null }, more));
    });
  }

  async returnItem(caller: Caller, itemId: string, input: ReturnWorkItemBody): Promise<WorkItem> {
    return this.db.tx(async (tx) => {
      const row = await this.itemAccess(tx, caller, itemId, "write");
      if (!RETURN_REASONS[input.reason]) throw new OrchestraError("invalid_reason", "the return reason is not supported");
      if (Number(row.version) !== input.expectedVersion) throw new OrchestraError("version_conflict", "the work item version changed");
      if (row.state !== "in_review") throw new OrchestraError("invalid_transition", "only an item in review can be returned");
      const setting = await tx.get<{ work_return_limit: number }>("SELECT work_return_limit FROM project_settings WHERE project_id = ?", row.project_id);
      const returns = Number(row.returns) + 1;
      const limit = Number(setting?.work_return_limit ?? DEFAULT_RETURN_LIMIT);
      if (returns >= limit) {
        return itemViewWithLabels(tx, await this.transition(tx, caller.id, row, "proposed", "return_limit", { returns, parkedReason: "return_limit" }));
      }
      const returned = await this.transition(tx, caller.id, row, "ready", input.reason, { returns });
      await tx.run("INSERT INTO work_dispatch_requesters (item_id, user_id, updated_at) VALUES (?, ?, ?) ON CONFLICT (item_id) DO UPDATE SET user_id = excluded.user_id, updated_at = excluded.updated_at", row.id, caller.id, this.time());
      return itemViewWithLabels(tx, returned);
    });
  }

  async getReturnLimit(caller: Caller, projectId: string): Promise<WorkReturnLimit> {
    return this.db.tx(async (tx) => {
      await this.projectAccess(tx, caller, projectId, "read");
      const setting = await tx.get<{ work_return_limit: number }>("SELECT work_return_limit FROM project_settings WHERE project_id = ?", projectId);
      return { workReturnLimit: Number(setting?.work_return_limit ?? DEFAULT_RETURN_LIMIT) };
    });
  }

  async setReturnLimit(caller: Caller, projectId: string, workReturnLimit: number): Promise<WorkReturnLimit> {
    if (!Number.isInteger(workReturnLimit) || workReturnLimit < 1 || workReturnLimit > 10) {
      throw new OrchestraError("invalid_input", "work_return_limit must be an integer from 1 to 10");
    }
    return this.db.tx(async (tx) => {
      await this.projectAccess(tx, caller, projectId, "admin");
      await tx.run(
        `INSERT INTO project_settings (project_id, work_return_limit) VALUES (?, ?)
         ON CONFLICT (project_id) DO UPDATE SET work_return_limit = excluded.work_return_limit`,
        projectId, workReturnLimit,
      );
      await this.audit(tx, caller.id, "project_setting.work_return_limit_set", projectId, null, { workReturnLimit: String(workReturnLimit) });
      return { workReturnLimit };
    });
  }

  async needsYou(caller: Caller): Promise<NeedsYouCard[]> {
    return this.db.tx(async (tx) => {
      const cards: NeedsYouCard[] = [];
      const parked = await tx.all<{ project_id: string; item_id: string; title: string; since: string }>(
        `SELECT w.project_id, w.id AS item_id, w.title,
         COALESCE((SELECT t.at FROM work_transitions t WHERE t.item_id = w.id ORDER BY t.at DESC, t.id DESC LIMIT 1), w.updated_at) AS since
         FROM work_items w JOIN project_members m ON m.project_id = w.project_id
         JOIN projects p ON p.id = w.project_id
         WHERE p.tenant_id = ? AND m.user_id = ? AND w.state = 'proposed' AND w.parked_reason = 'return_limit'
         ORDER BY since, w.project_id, w.id`, caller.tenant, caller.id,
      );
      for (const row of parked) cards.push({
        kind: "return_limit", projectId: row.project_id, itemId: row.item_id, title: row.title, reason: "return_limit", since: row.since,
      });
      const timedOut = await tx.all<{ project_id: string; item_id: string; title: string; reason: "pickup" | "review"; since: string }>(
        `SELECT w.project_id, w.id AS item_id, w.title, t.reason, t.since
         FROM work_items w JOIN work_timeouts t ON t.item_id = w.id
         JOIN project_members m ON m.project_id = w.project_id
         JOIN projects p ON p.id = w.project_id
         WHERE p.tenant_id = ? AND m.user_id = ? ORDER BY t.since, w.project_id, w.id`, caller.tenant, caller.id,
      );
      // A review card has the submission of its item: the person opens the pull request from the card.
      const reviewItems = timedOut.filter((row) => row.reason === "review").map((row) => row.item_id);
      const submissions = reviewItems.length === 0 ? new Map<string, WorkSubmission>() : await submissionViews(tx, await tx.all<SubmissionRow>(
        `${submissionSelect} WHERE s.item_id IN (${reviewItems.map(() => "?").join(", ")})`, ...reviewItems,
      ));
      for (const row of timedOut) cards.push({
        kind: "timed_out", projectId: row.project_id, itemId: row.item_id, title: row.title, reason: row.reason, since: row.since,
        submission: row.reason === "review" ? submissions.get(row.item_id) ?? null : null,
      });
      return cards.sort((a, b) => a.since.localeCompare(b.since) || a.projectId.localeCompare(b.projectId) || (a.itemId ?? "").localeCompare(b.itemId ?? ""));
    });
  }

  /** Lapse expired claims not linked to an agent session and record pickup/review timeout cards. */
  async sweep(now = this.now()): Promise<number> {
    const nowText = now.toISOString();
    const pickupBefore = new Date(now.getTime() - PICKUP_LIMIT_MS).toISOString();
    const reviewBefore = new Date(now.getTime() - REVIEW_LIMIT_MS).toISOString();
    return this.db.tx(async (tx) => {
      let changed = 0;

      const claims = await tx.all<ItemRow>(
        `${itemSelect} WHERE w.state = 'in_work' AND w.claim_until IS NOT NULL AND w.claim_until <= ?
         AND NOT EXISTS (SELECT 1 FROM agent_work_links l WHERE l.project_id = w.project_id AND l.item_id = w.id AND l.session_id = w.claim_holder)
         ORDER BY w.claim_until, w.id`,
        nowText,
      );
      for (const row of claims) {
        await this.transition(tx, SYSTEM_ACTOR, row, "ready", "claim_lapsed");
        changed++;
      }
      const due = await tx.all<ItemRow>(
        `${itemSelect} WHERE w.state IN ('ready', 'in_review') AND NOT EXISTS (
           SELECT 1 FROM work_timeouts t WHERE t.item_id = w.id
         ) AND COALESCE((SELECT MAX(t.at) FROM work_transitions t WHERE t.item_id = w.id AND t."to" = w.state), w.created_at) <= ?
         ORDER BY w.project_id, w.created_at, w.id`,
        // Pickup and review have the same default limit, but keep both branches explicit for later policy changes.
        pickupBefore < reviewBefore ? pickupBefore : reviewBefore,
      );
      for (const row of due) {
        const entry = await tx.get<{ at: string }>(
          `SELECT MAX(at) AS at FROM work_transitions WHERE item_id = ? AND "to" = ?`, row.id, row.state,
        );
        const enteredAt = entry?.at ?? row.created_at;
        const limit = row.state === "ready" ? PICKUP_LIMIT_MS : REVIEW_LIMIT_MS;
        if (Date.parse(enteredAt) + limit > now.getTime()) continue;
        const reason = row.state === "ready" ? "pickup" : "review";
        const inserted = await tx.get<TimeoutRow>(
          `INSERT INTO work_timeouts (item_id, reason, since) VALUES (?, ?, ?)
           ON CONFLICT (item_id) DO NOTHING RETURNING reason, since`,
          row.id, reason, nowText,
        );
        if (!inserted) continue;
        await this.audit(tx, SYSTEM_ACTOR, "work_item.timed_out", row.project_id, row.id, { state: row.state, reason });
        changed++;
      }
      return changed;
    });
  }
}
