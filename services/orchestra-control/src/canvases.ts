/**
 * Overview canvases (docs/design/overview-canvases.md): each person keeps up to 3 personal canvases for each project,
 * owners publish templates, and every save keeps a version. The service stores the documents and checks them with
 * `validateCanvas`; it never runs them. The web app runs a canvas in a sandboxed frame, and the frame reads data only
 * through the API with the rights of the viewer.
 *
 * Rights: any member (a viewer too) keeps personal canvases and their state; only the owner of a personal canvas reads
 * or changes it. Templates: any member reads them, only a project owner publishes, deletes or makes one the default.
 */
import {
  allows,
  BUILTIN_CANVAS_ID,
  CANVAS_PROPOSALS_KEPT,
  CANVAS_MAX_BYTES,
  CANVAS_PERSONAL_LIMIT,
  CANVAS_STATE_KEYS,
  CANVAS_TEMPLATE_LIMIT,
  CANVAS_VERSIONS_KEPT,
  CanvasStateKey,
  validateCanvas,
  type Canvas,
  type CanvasChoiceBody,
  type CanvasDocument,
  type CanvasList,
  type CanvasProposal,
  type CanvasProposalState,
  type CanvasSource,
  type CanvasState,
  type CanvasSummary,
  type CanvasVersionDetail,
  type CanvasVersionList,
  type Role,
} from "@orchestra/orchestra-contract";
import { looksLikeSecret, OrchestraError, type Caller } from "./store.ts";
import type { Db, Tx } from "./db.ts";

interface CanvasRow {
  id: string;
  project_id: string;
  scope: "personal" | "template";
  owner_user_id: string;
  name: string;
  version: number;
  author_user_id: string;
  source: CanvasSource;
  document: string;
  created_at: string;
  updated_at: string;
}

const COLUMNS = "id, project_id, scope, owner_user_id, name, version, author_user_id, source, document, created_at, updated_at";

const summaryView = (row: CanvasRow): CanvasSummary => ({
  id: row.id, projectId: row.project_id, scope: row.scope, ownerId: row.owner_user_id, name: row.name, version: row.version,
  authorId: row.author_user_id, source: row.source, createdAt: row.created_at, updatedAt: row.updated_at,
});

/** A document read from the store: it was checked when it was stored. */
const documentOf = (row: { document: string }): CanvasDocument => JSON.parse(row.document) as CanvasDocument;

/** Check a document from a request: 400 with each problem, or a secret in it. */
export function checkDocument(value: unknown): CanvasDocument {
  const result = validateCanvas(value);
  if (!result.ok) throw new OrchestraError("invalid_input", `the canvas is not valid: ${result.errors.slice(0, 10).join("; ")}`);
  const text = JSON.stringify(result.document);
  if (looksLikeSecret(text)) throw new OrchestraError("secret_detected", "the canvas looks like it holds a secret");
  return result.document;
}

interface ProposalRow {
  id: string;
  canvas_id: string;
  thread_id: string;
  base_version: number;
  note: string;
  state: CanvasProposalState;
  document: string;
  created_at: string;
  decided_at: string | null;
}

const proposalView = (row: ProposalRow): CanvasProposal => ({
  id: row.id, canvasId: row.canvas_id, threadId: row.thread_id, baseVersion: row.base_version, note: row.note, state: row.state,
  document: documentOf(row), createdAt: row.created_at, decidedAt: row.decided_at,
});

interface Access {
  role: Role;
  state: string;
}

async function access(tx: Tx, caller: Caller, projectId: string): Promise<Access> {
  const row = await tx.get<Access>(
    `SELECT p.state, m.role FROM projects p JOIN project_members m ON m.project_id = p.id
     WHERE p.id = ? AND p.tenant_id = ? AND m.user_id = ?`,
    projectId, caller.tenant, caller.id,
  );
  if (!row || !allows(row.role, "read")) throw new OrchestraError("not_found", "no such project");
  return row;
}

function active(project: Access): void {
  if (project.state !== "active") throw new OrchestraError("invalid_state", "the project is archived");
}

function owner(project: Access, what: string): void {
  if (!allows(project.role, "admin")) throw new OrchestraError("forbidden", `only a project owner may ${what}`);
}

export class CanvasStore {
  constructor(readonly db: Db, private readonly now: () => Date = () => new Date()) {}

  private async audit(tx: Tx, caller: Caller, action: string, projectId: string, target: string, details: Record<string, unknown> = {}): Promise<void> {
    await tx.run(
      "INSERT INTO audit (id, at, actor, action, result, project_id, target, details) VALUES (?, ?, ?, ?, 'ok', ?, ?, ?)",
      crypto.randomUUID(), this.now().toISOString(), caller.id, action, projectId, target, JSON.stringify(details),
    );
  }

  /** A canvas that the caller may read: a personal canvas of the caller, or a template of the project. */
  private async readable(tx: Tx, caller: Caller, projectId: string, canvasId: string): Promise<CanvasRow> {
    const row = await tx.get<CanvasRow>(`SELECT ${COLUMNS} FROM canvases WHERE id = ? AND project_id = ?`, canvasId, projectId);
    if (!row || (row.scope === "personal" && row.owner_user_id !== caller.id)) throw new OrchestraError("not_found", "no such canvas");
    return row;
  }

  private async trusted(tx: Tx, caller: Caller, row: CanvasRow): Promise<boolean> {
    if (row.author_user_id === caller.id && row.source !== "import") return true;
    const trust = await tx.get<{ version: number }>(
      "SELECT version FROM canvas_trust WHERE user_id = ? AND canvas_id = ? AND version = ?", caller.id, row.id, row.version,
    );
    return trust !== null;
  }

  private async view(tx: Tx, caller: Caller, row: CanvasRow): Promise<Canvas> {
    return { ...summaryView(row), document: documentOf(row), trusted: await this.trusted(tx, caller, row) };
  }

  private async addVersion(tx: Tx, row: CanvasRow): Promise<void> {
    await tx.run(
      `INSERT INTO canvas_versions (canvas_id, version, name, author_user_id, source, document, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      row.id, row.version, row.name, row.author_user_id, row.source, row.document, row.updated_at,
    );
    await tx.run("DELETE FROM canvas_versions WHERE canvas_id = ? AND version <= ?", row.id, row.version - CANVAS_VERSIONS_KEPT);
  }

  async list(caller: Caller, projectId: string): Promise<CanvasList> {
    return this.db.tx(async (tx) => {
      await access(tx, caller, projectId);
      const personal = await tx.all<CanvasRow>(
        `SELECT ${COLUMNS} FROM canvases WHERE project_id = ? AND scope = 'personal' AND owner_user_id = ? ORDER BY created_at, rowid`,
        projectId, caller.id,
      );
      const templates = await tx.all<CanvasRow>(
        `SELECT ${COLUMNS} FROM canvases WHERE project_id = ? AND scope = 'template' ORDER BY name, id`, projectId,
      );
      const choice = await tx.get<{ default_canvas_id: string | null; template_id: string | null }>(
        "SELECT default_canvas_id, template_id FROM canvas_choices WHERE project_id = ? AND user_id = ?", projectId, caller.id,
      );
      const projectDefault = await tx.get<{ template_id: string }>("SELECT template_id FROM canvas_project_defaults WHERE project_id = ?", projectId);
      const views: Canvas[] = [];
      for (const row of personal) views.push(await this.view(tx, caller, row));
      return {
        personal: views,
        templates: templates.map(summaryView),
        choice: { defaultCanvasId: choice?.default_canvas_id ?? null, templateId: choice?.template_id ?? null },
        projectDefaultTemplateId: projectDefault?.template_id ?? null,
        limits: { personal: CANVAS_PERSONAL_LIMIT, templates: CANVAS_TEMPLATE_LIMIT, bytes: CANVAS_MAX_BYTES },
      };
    });
  }

  async get(caller: Caller, projectId: string, canvasId: string): Promise<Canvas> {
    return this.db.tx(async (tx) => {
      await access(tx, caller, projectId);
      return this.view(tx, caller, await this.readable(tx, caller, projectId, canvasId));
    });
  }

  /**
   * A new personal canvas: from a document (the code view, or an imported file), or a copy of a template. At most 3
   * for each person and project (409 `limit_reached`). The same `clientId` again gives the same canvas.
   */
  async create(
    caller: Caller,
    projectId: string,
    input: { document?: unknown; source: "editor" | "import"; fromTemplateId?: string; clientId?: string },
  ): Promise<{ canvas: Canvas; created: boolean }> {
    const fromDocument = input.fromTemplateId === undefined ? checkDocument(input.document) : null;
    return this.db.tx(async (tx) => {
      const project = await access(tx, caller, projectId);
      active(project);
      if (input.clientId !== undefined) {
        const existing = await tx.get<CanvasRow>(
          `SELECT ${COLUMNS} FROM canvases WHERE project_id = ? AND owner_user_id = ? AND client_id = ?`, projectId, caller.id, input.clientId,
        );
        if (existing) {
          if (existing.scope !== "personal") throw new OrchestraError("conflict", "the client id was used for a template");
          return { canvas: await this.view(tx, caller, existing), created: false };
        }
      }
      const count = await tx.get<{ n: number }>(
        "SELECT COUNT(*) AS n FROM canvases WHERE project_id = ? AND scope = 'personal' AND owner_user_id = ?", projectId, caller.id,
      );
      if ((count?.n ?? 0) >= CANVAS_PERSONAL_LIMIT) {
        throw new OrchestraError("limit_reached", `a person keeps at most ${CANVAS_PERSONAL_LIMIT} canvases in a project; delete one first`);
      }
      let document: CanvasDocument;
      let author = caller.id;
      let source: CanvasSource = input.source;
      if (fromDocument) {
        document = fromDocument;
      } else {
        const template = await tx.get<CanvasRow>(
          `SELECT ${COLUMNS} FROM canvases WHERE id = ? AND project_id = ? AND scope = 'template'`, input.fromTemplateId!, projectId,
        );
        if (!template) throw new OrchestraError("not_found", "no such template");
        document = documentOf(template);
        author = template.author_user_id;
        source = "template";
      }
      const at = this.now().toISOString();
      const row: CanvasRow = {
        id: `cnv_${crypto.randomUUID().replaceAll("-", "")}`, project_id: projectId, scope: "personal", owner_user_id: caller.id,
        name: document.name, version: 1, author_user_id: author, source, document: JSON.stringify(document), created_at: at, updated_at: at,
      };
      await tx.run(
        `INSERT INTO canvases (${COLUMNS}, client_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        row.id, row.project_id, row.scope, row.owner_user_id, row.name, row.version, row.author_user_id, row.source, row.document,
        row.created_at, row.updated_at, input.clientId ?? null,
      );
      await this.addVersion(tx, row);
      await this.audit(tx, caller, "canvas.created", projectId, row.id, { source, fromTemplateId: input.fromTemplateId ?? null });
      return { canvas: await this.view(tx, caller, row), created: true };
    });
  }

  /** Save a new version of a personal canvas of the caller (409 `version_conflict` when `expectedVersion` is old). */
  async update(caller: Caller, projectId: string, canvasId: string, input: { document: unknown; expectedVersion: number; source: "editor" | "import" }): Promise<Canvas> {
    const document = checkDocument(input.document);
    return this.db.tx(async (tx) => {
      const project = await access(tx, caller, projectId);
      active(project);
      const row = await this.readable(tx, caller, projectId, canvasId);
      if (row.scope !== "personal") throw new OrchestraError("forbidden", "a template is changed by publishing a canvas again");
      if (row.version !== input.expectedVersion) throw new OrchestraError("version_conflict", `the canvas is at version ${row.version}`);
      const next: CanvasRow = {
        ...row, name: document.name, version: row.version + 1, author_user_id: caller.id, source: input.source,
        document: JSON.stringify(document), updated_at: this.now().toISOString(),
      };
      await tx.run(
        "UPDATE canvases SET name = ?, version = ?, author_user_id = ?, source = ?, document = ?, updated_at = ? WHERE id = ?",
        next.name, next.version, next.author_user_id, next.source, next.document, next.updated_at, row.id,
      );
      await this.addVersion(tx, next);
      await this.audit(tx, caller, "canvas.updated", projectId, row.id, { version: next.version, source: next.source });
      return this.view(tx, caller, next);
    });
  }

  /** Delete a personal canvas of the caller, or (a project owner) a template. Choices that named it fall back. */
  async remove(caller: Caller, projectId: string, canvasId: string): Promise<void> {
    await this.db.tx(async (tx) => {
      const project = await access(tx, caller, projectId);
      const row = await this.readable(tx, caller, projectId, canvasId);
      if (row.scope === "template") owner(project, "delete a template");
      await tx.run("DELETE FROM canvases WHERE id = ?", row.id);
      await tx.run("DELETE FROM canvas_versions WHERE canvas_id = ?", row.id);
      await tx.run("DELETE FROM canvas_trust WHERE canvas_id = ?", row.id);
      await tx.run("DELETE FROM canvas_state WHERE project_id = ? AND canvas_id = ?", projectId, row.id);
      await tx.run("UPDATE canvas_choices SET default_canvas_id = NULL WHERE project_id = ? AND default_canvas_id = ?", projectId, row.id);
      await tx.run("UPDATE canvas_choices SET template_id = NULL WHERE project_id = ? AND template_id = ?", projectId, row.id);
      await tx.run("DELETE FROM canvas_project_defaults WHERE project_id = ? AND template_id = ?", projectId, row.id);
      await tx.run("DELETE FROM canvas_proposals WHERE canvas_id = ?", row.id);
      await this.audit(tx, caller, "canvas.deleted", projectId, row.id, { scope: row.scope });
    });
  }

  async versions(caller: Caller, projectId: string, canvasId: string): Promise<CanvasVersionList> {
    return this.db.tx(async (tx) => {
      await access(tx, caller, projectId);
      const row = await this.readable(tx, caller, projectId, canvasId);
      const items = await tx.all<{ version: number; name: string; author_user_id: string; source: CanvasSource; created_at: string }>(
        "SELECT version, name, author_user_id, source, created_at FROM canvas_versions WHERE canvas_id = ? ORDER BY version DESC", row.id,
      );
      return { items: items.map((v) => ({ version: v.version, name: v.name, authorId: v.author_user_id, source: v.source, createdAt: v.created_at })) };
    });
  }

  async version(caller: Caller, projectId: string, canvasId: string, version: number): Promise<CanvasVersionDetail> {
    return this.db.tx(async (tx) => {
      await access(tx, caller, projectId);
      const row = await this.readable(tx, caller, projectId, canvasId);
      const v = await tx.get<{ version: number; name: string; author_user_id: string; source: CanvasSource; document: string; created_at: string }>(
        "SELECT version, name, author_user_id, source, document, created_at FROM canvas_versions WHERE canvas_id = ? AND version = ?", row.id, version,
      );
      if (!v) throw new OrchestraError("not_found", "no such version");
      return { version: v.version, name: v.name, authorId: v.author_user_id, source: v.source, createdAt: v.created_at, document: documentOf(v) };
    });
  }

  /** The caller's default personal canvas and picked template. Each must exist (and the canvas be the caller's). */
  async setChoice(caller: Caller, projectId: string, choice: CanvasChoiceBody): Promise<CanvasChoiceBody> {
    return this.db.tx(async (tx) => {
      await access(tx, caller, projectId);
      if (choice.defaultCanvasId !== null) {
        const row = await this.readable(tx, caller, projectId, choice.defaultCanvasId);
        if (row.scope !== "personal") throw new OrchestraError("invalid_input", "defaultCanvasId must be a personal canvas; pick a template with templateId");
      }
      if (choice.templateId !== null) {
        const row = await this.readable(tx, caller, projectId, choice.templateId);
        if (row.scope !== "template") throw new OrchestraError("invalid_input", "templateId must be a template of the project");
      }
      await tx.run(
        `INSERT INTO canvas_choices (project_id, user_id, default_canvas_id, template_id, updated_at) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT (project_id, user_id) DO UPDATE SET default_canvas_id = excluded.default_canvas_id, template_id = excluded.template_id, updated_at = excluded.updated_at`,
        projectId, caller.id, choice.defaultCanvasId, choice.templateId, this.now().toISOString(),
      );
      return choice;
    });
  }

  /**
   * A project owner publishes one of their personal canvases as a template (a new template, at most 20), or as the
   * next version of a template that it was published to before (`templateId`).
   */
  async publish(caller: Caller, projectId: string, canvasId: string, templateId?: string): Promise<CanvasSummary> {
    return this.db.tx(async (tx) => {
      const project = await access(tx, caller, projectId);
      owner(project, "publish a template");
      active(project);
      const source = await this.readable(tx, caller, projectId, canvasId);
      if (source.scope !== "personal") throw new OrchestraError("invalid_input", "publish a personal canvas");
      const at = this.now().toISOString();
      if (templateId !== undefined) {
        const template = await tx.get<CanvasRow>(`SELECT ${COLUMNS} FROM canvases WHERE id = ? AND project_id = ? AND scope = 'template'`, templateId, projectId);
        if (!template) throw new OrchestraError("not_found", "no such template");
        const next: CanvasRow = {
          ...template, name: source.name, version: template.version + 1, owner_user_id: caller.id, author_user_id: source.author_user_id,
          source: "template", document: source.document, updated_at: at,
        };
        await tx.run(
          "UPDATE canvases SET name = ?, version = ?, owner_user_id = ?, author_user_id = ?, source = ?, document = ?, updated_at = ? WHERE id = ?",
          next.name, next.version, next.owner_user_id, next.author_user_id, next.source, next.document, next.updated_at, next.id,
        );
        await this.addVersion(tx, next);
        await this.audit(tx, caller, "canvas.published", projectId, next.id, { from: source.id, version: next.version });
        return summaryView(next);
      }
      const count = await tx.get<{ n: number }>("SELECT COUNT(*) AS n FROM canvases WHERE project_id = ? AND scope = 'template'", projectId);
      if ((count?.n ?? 0) >= CANVAS_TEMPLATE_LIMIT) throw new OrchestraError("limit_reached", `a project keeps at most ${CANVAS_TEMPLATE_LIMIT} templates`);
      const row: CanvasRow = {
        id: `cnv_${crypto.randomUUID().replaceAll("-", "")}`, project_id: projectId, scope: "template", owner_user_id: caller.id,
        name: source.name, version: 1, author_user_id: source.author_user_id, source: "template", document: source.document, created_at: at, updated_at: at,
      };
      await tx.run(
        `INSERT INTO canvases (${COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        row.id, row.project_id, row.scope, row.owner_user_id, row.name, row.version, row.author_user_id, row.source, row.document, row.created_at, row.updated_at,
      );
      await this.addVersion(tx, row);
      await this.audit(tx, caller, "canvas.published", projectId, row.id, { from: source.id, version: 1 });
      return summaryView(row);
    });
  }

  /** A project owner makes a template the default of the project, or clears it (null: the built-in canvas). */
  async setProjectDefault(caller: Caller, projectId: string, templateId: string | null): Promise<{ templateId: string | null }> {
    return this.db.tx(async (tx) => {
      const project = await access(tx, caller, projectId);
      owner(project, "set the default canvas of the project");
      active(project);
      if (templateId === null) {
        await tx.run("DELETE FROM canvas_project_defaults WHERE project_id = ?", projectId);
      } else {
        const row = await tx.get<{ id: string }>("SELECT id FROM canvases WHERE id = ? AND project_id = ? AND scope = 'template'", templateId, projectId);
        if (!row) throw new OrchestraError("not_found", "no such template");
        await tx.run(
          `INSERT INTO canvas_project_defaults (project_id, template_id, set_by, updated_at) VALUES (?, ?, ?, ?)
           ON CONFLICT (project_id) DO UPDATE SET template_id = excluded.template_id, set_by = excluded.set_by, updated_at = excluded.updated_at`,
          projectId, templateId, caller.id, this.now().toISOString(),
        );
      }
      await this.audit(tx, caller, "canvas.project_default", projectId, templateId ?? BUILTIN_CANVAS_ID);
      return { templateId };
    });
  }

  /** The caller says "Run" for this version of a canvas whose code is from another person or a file. */
  async trust(caller: Caller, projectId: string, canvasId: string, version: number): Promise<Canvas> {
    return this.db.tx(async (tx) => {
      await access(tx, caller, projectId);
      const row = await this.readable(tx, caller, projectId, canvasId);
      if (row.version !== version) throw new OrchestraError("version_conflict", `the canvas is at version ${row.version}`);
      await tx.run(
        "INSERT INTO canvas_trust (user_id, canvas_id, version, trusted_at) VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING",
        caller.id, row.id, version, this.now().toISOString(),
      );
      await this.audit(tx, caller, "canvas.trusted", projectId, row.id, { version, authorId: row.author_user_id });
      return this.view(tx, caller, row);
    });
  }

  private async stateTarget(tx: Tx, caller: Caller, projectId: string, canvasId: string): Promise<void> {
    await access(tx, caller, projectId);
    if (canvasId !== BUILTIN_CANVAS_ID) await this.readable(tx, caller, projectId, canvasId);
  }

  /** A personal canvas of the caller, for the lead (canvas-lead.ts): 404 for another person's canvas and for a template. */
  async personal(caller: Caller, projectId: string, canvasId: string): Promise<{ id: string; version: number; document: CanvasDocument }> {
    return this.db.tx(async (tx) => {
      await access(tx, caller, projectId);
      const row = await this.readable(tx, caller, projectId, canvasId);
      if (row.scope !== "personal") throw new OrchestraError("invalid_input", "the lead edits a personal canvas; copy the template first");
      return { id: row.id, version: row.version, document: documentOf(row) };
    });
  }

  /**
   * The lead of a canvas thread proposes a document (the tool canvas_propose). `caller` is the owner of the lead; the
   * canvas must be a personal canvas of that person. The document is checked as a save (64 KiB, schema, markup, script,
   * secrets) and kept as a proposal, never as a version. Only the newest 10 of a person and canvas are kept.
   */
  async propose(caller: Caller, projectId: string, input: { canvasId: string; threadId: string; document: unknown; note: string }): Promise<CanvasProposal> {
    const document = checkDocument(input.document);
    if (looksLikeSecret(input.note)) throw new OrchestraError("secret_detected", "the note looks like a secret");
    return this.db.tx(async (tx) => {
      const project = await access(tx, caller, projectId);
      active(project);
      const row = await this.readable(tx, caller, projectId, input.canvasId);
      if (row.scope !== "personal") throw new OrchestraError("invalid_input", "the lead proposes for a personal canvas only");
      const proposal: ProposalRow = {
        id: `cnp_${crypto.randomUUID().replaceAll("-", "")}`, canvas_id: row.id, thread_id: input.threadId, base_version: row.version,
        note: input.note, state: "open", document: JSON.stringify(document), created_at: this.now().toISOString(), decided_at: null,
      };
      await tx.run(
        `INSERT INTO canvas_proposals (id, project_id, canvas_id, user_id, thread_id, base_version, note, state, document, created_at, decided_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)`,
        proposal.id, projectId, row.id, caller.id, proposal.thread_id, proposal.base_version, proposal.note, proposal.state, proposal.document,
        proposal.created_at,
      );
      const old = await tx.all<{ id: string }>(
        "SELECT id FROM canvas_proposals WHERE canvas_id = ? AND user_id = ? ORDER BY created_at DESC, rowid DESC LIMIT -1 OFFSET ?",
        row.id, caller.id, CANVAS_PROPOSALS_KEPT,
      );
      for (const { id } of old) await tx.run("DELETE FROM canvas_proposals WHERE id = ?", id);
      await this.audit(tx, caller, "canvas.proposed", projectId, row.id, { proposalId: proposal.id, threadId: input.threadId });
      return proposalView(proposal);
    });
  }

  /** The caller's proposals for a personal canvas, newest first. Nobody else reads them (404 as for the canvas). */
  async proposals(caller: Caller, projectId: string, canvasId: string): Promise<CanvasProposal[]> {
    return this.db.tx(async (tx) => {
      await access(tx, caller, projectId);
      const row = await this.readable(tx, caller, projectId, canvasId);
      const rows = await tx.all<ProposalRow>(
        `SELECT id, canvas_id, thread_id, base_version, note, state, document, created_at, decided_at FROM canvas_proposals
         WHERE canvas_id = ? AND user_id = ? ORDER BY created_at DESC, rowid DESC LIMIT ?`,
        row.id, caller.id, CANVAS_PROPOSALS_KEPT,
      );
      return rows.map(proposalView);
    });
  }

  /**
   * Accept or reject an open proposal. Accepting does not save: the web app puts the document in the code view, and
   * Save makes the version as for any edit. A decided proposal is 409 `invalid_state`.
   */
  async decide(caller: Caller, projectId: string, canvasId: string, proposalId: string, decision: "accepted" | "rejected"): Promise<CanvasProposal> {
    return this.db.tx(async (tx) => {
      await access(tx, caller, projectId);
      const canvas = await this.readable(tx, caller, projectId, canvasId);
      const row = await tx.get<ProposalRow>(
        `SELECT id, canvas_id, thread_id, base_version, note, state, document, created_at, decided_at FROM canvas_proposals
         WHERE id = ? AND canvas_id = ? AND user_id = ?`,
        proposalId, canvas.id, caller.id,
      );
      if (!row) throw new OrchestraError("not_found", "no such proposal");
      if (row.state === decision) return proposalView(row);
      if (row.state !== "open") throw new OrchestraError("invalid_state", `the proposal was ${row.state}`);
      const decided: ProposalRow = { ...row, state: decision, decided_at: this.now().toISOString() };
      await tx.run("UPDATE canvas_proposals SET state = ?, decided_at = ? WHERE id = ? AND state = 'open'", decided.state, decided.decided_at, row.id);
      await this.audit(tx, caller, `canvas.proposal_${decision}`, projectId, canvas.id, { proposalId: row.id });
      return proposalView(decided);
    });
  }

  /** The caller's saved state of a canvas (the built-in canvas is `builtin`). */
  async state(caller: Caller, projectId: string, canvasId: string): Promise<CanvasState> {
    return this.db.tx(async (tx) => {
      await this.stateTarget(tx, caller, projectId, canvasId);
      const rows = await tx.all<{ key: string; value: string }>(
        "SELECT key, value FROM canvas_state WHERE project_id = ? AND canvas_id = ? AND user_id = ? ORDER BY key", projectId, canvasId, caller.id,
      );
      return { values: Object.fromEntries(rows.map((row) => [row.key, JSON.parse(row.value)])) };
    });
  }

  /** Save one value (at most 4 KiB, checked by the route) under a key; at most 32 keys for each person and canvas. */
  async saveState(caller: Caller, projectId: string, canvasId: string, key: string, value: unknown): Promise<void> {
    if (!CanvasStateKey.safeParse(key).success) throw new OrchestraError("invalid_input", "a state key is 1 to 64 letters, digits, _ . or -");
    const text = JSON.stringify(value ?? null);
    if (looksLikeSecret(text)) throw new OrchestraError("secret_detected", "the value looks like a secret");
    await this.db.tx(async (tx) => {
      await this.stateTarget(tx, caller, projectId, canvasId);
      const exists = await tx.get<{ key: string }>(
        "SELECT key FROM canvas_state WHERE project_id = ? AND canvas_id = ? AND user_id = ? AND key = ?", projectId, canvasId, caller.id, key,
      );
      if (!exists) {
        const count = await tx.get<{ n: number }>(
          "SELECT COUNT(*) AS n FROM canvas_state WHERE project_id = ? AND canvas_id = ? AND user_id = ?", projectId, canvasId, caller.id,
        );
        if ((count?.n ?? 0) >= CANVAS_STATE_KEYS) throw new OrchestraError("limit_reached", `a canvas keeps at most ${CANVAS_STATE_KEYS} state keys`);
      }
      await tx.run(
        `INSERT INTO canvas_state (project_id, canvas_id, user_id, key, value, updated_at) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT (project_id, canvas_id, user_id, key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
        projectId, canvasId, caller.id, key, text, this.now().toISOString(),
      );
    });
  }
}
