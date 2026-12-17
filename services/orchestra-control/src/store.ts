/**
 * Projects and members: the store and its rules. Each method takes the caller and checks its role, as V4's
 * `IProjects` took the principal (V4: src/Orchestra.Projects/InMemory/InMemoryProjects.cs). The rules and their ids are
 * those of V4 `docs/blocks/projects.md` (PRJ-*) and `src/Orchestra.Control/Api/ProjectRights.cs` / `MemberRoutes.cs`.
 *
 * - PRJ-1, identity "404 not 403": a person with no role on a project gets `not_found`, the same as for a missing id.
 *   A person with a role that is too small gets `forbidden`.
 * - PRJ-2: only a person (a signed-in user) makes a project, for their own account. The body never names the account.
 * - PRJ-3: the creator gets the role owner in the same transaction as the record; no project exists without an owner.
 * - PRJ-4, PRJ-9: the same client project id gives the same project; with another name it is a `conflict`.
 * - Keys and names (docs/design/project-agents.md §4): a shared project has a key, unique in the tenant and never
 *   changed (`key_taken`); a shared project name is unique in the tenant, case-insensitive (`name_taken`), checked at
 *   create and rename. A workspace has no key and its name is not checked. Old duplicate names stay.
 * - PRJ-5: active to archived is the only move. An archived project takes no change (`invalid_state`).
 * - PRJ-6, PRJ-15: only an owner renames or archives. A rename to the same name writes nothing.
 * - PRJ-7: the archive reason is from a closed list.
 * - PRJ-8, PRJ-14: an audit row in the same transaction; ids and codes only, never the name.
 * - PRJ-10: name rules, and a name that looks like a secret is refused (`secret_detected`).
 * - PRJ-11: at most 50 active projects for each account.
 * - PRJ-12: the list is in the order created time, then id; archived projects only when asked.
 * - Members (MemberRoutes.cs): only an owner sets a role or removes a member; the creator stays an owner and cannot be
 *   removed; the last owner cannot be demoted or removed (`last_owner`).
 */
import { createHash } from "node:crypto";
import {
  allows, deriveProjectKey, PREFERENCE_KEYS, PROJECT_KEY_PATTERN, preferenceValue, TRACKING_MODES, validPreferences, type ArchiveReason, type Level, type Member,
  type PreferenceDocument, type Project, type ProjectRepo, type ProjectState, type Role, type SetPreferencesBody, type TrackingMode,
} from "@orchestra/orchestra-contract";
import { cleanRepoKey, isRepoKey, MAX_REPOS } from "@orchestra/repo-key";
import type { Db, Tx } from "./db.ts";
import { revokeProject } from "./capabilities.ts";

/** A signed-in person. */
export interface Caller {
  id: string;
  tenant: string;
  login: string;
}

export type ErrorCode =
  | "not_found"
  | "forbidden"
  | "invalid_input"
  | "secret_detected"
  | "invalid_state"
  | "conflict"
  | "git_login_missing"
  | "repo_unreachable"
  | "host_unavailable"
  | "limit_reached"
  | "last_owner"
  | "version_conflict"
  | "invalid_transition"
  | "cross_project"
  | "cycle_detected"
  | "already_claimed"
  | "dependency_open"
  | "session_mismatch"
  | "claim_lost"
  | "invalid_reason"
  | "self_complete"
  | "key_taken"
  | "name_taken"
  | "unavailable";

const STATUS: Record<ErrorCode, number> = {
  not_found: 404,
  forbidden: 403,
  invalid_input: 400,
  secret_detected: 400,
  invalid_state: 409,
  git_login_missing: 409,
  repo_unreachable: 422,
  host_unavailable: 502,
  conflict: 409,
  limit_reached: 409,
  last_owner: 409,
  version_conflict: 409,
  invalid_transition: 409,
  cross_project: 400,
  cycle_detected: 409,
  already_claimed: 409,
  dependency_open: 409,
  session_mismatch: 403,
  claim_lost: 409,
  invalid_reason: 400,
  self_complete: 409,
  key_taken: 409,
  name_taken: 409,
  unavailable: 503,
};

export class OrchestraError extends Error {
  readonly status: number;
  constructor(readonly code: ErrorCode, message: string) {
    super(message);
    this.status = STATUS[code];
  }
}

/** V4 `ProjectsLimits` (PRJ-10, PRJ-11). */
export const LIMITS = { maxActivePerAccount: 50, maxNameLength: 80, maxList: 200 } as const;

/** V4 `InMemoryProjects.SecretMarks`: a name with one of these marks looks like a key (PRJ-10, SEC-1). */
const SECRET_MARKS = [
  /sk-[A-Za-z0-9]{16,}/,
  /AKIA[0-9A-Z]{16}/,
  /gh[pousr]_[A-Za-z0-9]{20,}/,
  /xox[abprs]-[A-Za-z0-9-]{10,}/,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /(api[_-]?key|secret|token|password)\s*[:=]\s*\S{8,}/i,
];

export const looksLikeSecret = (text: string): boolean => SECRET_MARKS.some((mark) => mark.test(text));

/** The project id comes from the account and the client project id, so a retry gets the same id (V4 `MakeId`, PRJ-4). */
export function projectId(tenant: string, owner: string, clientProjectId: string): string {
  return "prj_" + createHash("sha256").update(`${tenant}\n${owner}\n${clientProjectId}`).digest("hex").slice(0, 20);
}


interface ProjectRow {
  id: string;
  tenant_id: string;
  name: string;
  /** Null for a workspace; missing only on a row read before the migration. */
  key?: string | null;
  owner_user_id: string;
  client_project_id: string;
  kind: string;
  /** Missing only on a row read before the migration. */
  tracking_mode?: string | null;
  state: string;
  version: number;
  created_at: string;
  updated_at: string;
  archived_at: string | null;
  role?: string | null;
}

// ClientProjectId rejects an empty value, so this stable create-once key cannot collide with an API-created project.
const WORKSPACE_CLIENT_PROJECT_ID = "";


interface MemberRow {
  user_id: string;
  role: string;
  added_at: string;
  login: string | null;
}

interface ProjectRepoRow {
  project_id: string;
  repo_key: string;
  base_branch: string | null;
  default_branch: string | null;
  verified: number;
  position: number;
  added_by: string;
  added_at: string;
}

const view = (row: ProjectRow, role: Role): Project => ({
  id: row.id,
  name: row.name,
  key: row.key ?? null,
  kind: row.kind as Project["kind"],
  state: row.state as ProjectState,
  version: Number(row.version),
  ownerId: row.owner_user_id,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
  archivedAt: row.archived_at,
  role,
  trackingMode: (TRACKING_MODES as readonly string[]).includes(row.tracking_mode ?? "") ? (row.tracking_mode as TrackingMode) : "workflow",
});


const repoView = (row: ProjectRepoRow): ProjectRepo => ({
  repo: row.repo_key,
  baseBranch: row.base_branch,
  position: Number(row.position),
  addedBy: row.added_by,
  defaultBranch: row.default_branch,
  verified: Number(row.verified) === 1,
  addedAt: row.added_at,
});

export interface StoreOptions {
  now?: () => Date;
}

export class OrchestraStore {
  private readonly now: () => Date;

  constructor(readonly db: Db, options: StoreOptions = {}) {
    this.now = options.now ?? (() => new Date());
  }

  private time(): string {
    return this.now().toISOString();
  }

  /** True when the database answers (`/healthz`). */
  async ping(): Promise<boolean> {
    try {
      return (await this.db.get<{ one: number }>("SELECT 1 AS one"))?.one == 1;
    } catch {
      return false;
    }
  }

  /** Keep the sign-in name of a person (for the member list). */
  async touchUser(caller: Caller): Promise<void> {
    const now = this.time();
    await this.db.run(
      `INSERT INTO users (id, tenant_id, login, first_seen_at, last_seen_at) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (id) DO UPDATE SET login = excluded.login, last_seen_at = excluded.last_seen_at`,
      caller.id, caller.tenant, caller.login, now, now,
    );
  }

  private async audit(
    tx: Tx,
    caller: Caller,
    action: string,
    result: string,
    projectId: string | null,
    target: string | null,
    details: Record<string, string> = {},
  ): Promise<void> {
    await tx.run(
      "INSERT INTO audit (id, at, actor, action, result, project_id, target, details) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      crypto.randomUUID(), this.time(), caller.id, action, result, projectId, target, JSON.stringify(details),
    );
  }

  /** A refusal writes an audit row with the person and the target, never a name (V4 `MemberRoutes.Denied`). */
  private async deny(caller: Caller, error: OrchestraError, action: string, projectId: string, target: string | null): Promise<never> {
    await this.db.tx((tx) => this.audit(tx, caller, "denied", error.code, projectId, target, { action })).catch(() => {});
    throw error;
  }

  private checkName(name: string): void {
    // The contract checks the length and the control characters too; the store checks again (it is the owner of the rule).
    if (!name || name.length > LIMITS.maxNameLength || /[\u0000-\u001f\u007f-\u009f]/.test(name) || !name.trim()) {
      throw new OrchestraError("invalid_input", "the name must have 1 to 80 characters and no control character");
    }
    if (looksLikeSecret(name)) throw new OrchestraError("secret_detected", "the name looks like a secret");
  }

  /** The project and the caller's role; `not_found` when the caller has none (PRJ-1). */
  private async access(tx: Tx, caller: Caller, id: string): Promise<{ row: ProjectRow; role: Role }> {
    const row = await tx.get<ProjectRow>(
      `SELECT p.*, m.role AS role FROM projects p JOIN project_members m ON m.project_id = p.id AND m.user_id = ?
       WHERE p.id = ? AND p.tenant_id = ?`,
      caller.id, id, caller.tenant,
    );
    if (!row || !row.role) throw new OrchestraError("not_found", "no such project");
    return { row, role: row.role as Role };
  }

  /** `access` and a level: a role that is too small is `forbidden` (the person can see the project). */
  private async require(tx: Tx, caller: Caller, id: string, level: Level, action: string) {
    const found = await this.access(tx, caller, id);
    if (!allows(found.role, level)) {
      const what = level === "admin" ? "an owner" : "a member or an owner";
      return this.deny(caller, new OrchestraError("forbidden", `only ${what} may ${action}`), action, id, null);
    }
    return found;
  }

  /** `name_taken` when another shared project of the tenant has this name, case-insensitive. Workspaces do not count. */
  private async checkNameFree(tx: Tx, tenant: string, name: string, exceptId: string | null): Promise<void> {
    const wanted = name.toLowerCase();
    const rows = await tx.all<{ id: string; name: string }>("SELECT id, name FROM projects WHERE tenant_id = ? AND kind = 'project'", tenant);
    if (rows.some((row) => row.id !== exceptId && row.name.toLowerCase() === wanted)) {
      throw new OrchestraError("name_taken", "another project has this name");
    }
  }

  async createProject(caller: Caller, input: { name: string; clientProjectId?: string; key?: string }): Promise<{ project: Project; created: boolean }> {
    this.checkName(input.name);
    const key = input.key ?? deriveProjectKey(input.name);
    if (!PROJECT_KEY_PATTERN.test(key)) {
      throw new OrchestraError("invalid_input", "the key must start with a lowercase letter and have 2 to 40 lowercase letters, digits or dashes");
    }
    const client = input.clientProjectId ?? crypto.randomUUID();
    if (client === WORKSPACE_CLIENT_PROJECT_ID) throw new OrchestraError("conflict", "the client project id is reserved for the workspace");
    const id = projectId(caller.tenant, caller.id, client);
    return this.db.tx(async (tx) => {
      const existing = await tx.get<ProjectRow>("SELECT * FROM projects WHERE tenant_id = ? AND owner_user_id = ? AND client_project_id = ?", caller.tenant, caller.id, client);
      if (existing) {
        if (existing.kind !== "project" || existing.name !== input.name) throw new OrchestraError("conflict", "the client project id is in use with another name");
        // A replay without a key gets the project with its key; a replay with another key is another request.
        if (input.key !== undefined && (existing.key ?? null) !== input.key) throw new OrchestraError("conflict", "the client project id is in use with another key");
        const { role } = await this.access(tx, caller, existing.id);
        return { project: view(existing, role), created: false };
      }
      const active = await tx.get<{ n: number }>(
        "SELECT COUNT(*) AS n FROM projects WHERE tenant_id = ? AND owner_user_id = ? AND state = 'active' AND kind = 'project'",
        caller.tenant,
        caller.id,
      );
      if (Number(active?.n ?? 0) >= LIMITS.maxActivePerAccount) {
        throw new OrchestraError("limit_reached", `an account has at most ${LIMITS.maxActivePerAccount} active projects`);
      }
      await this.checkNameFree(tx, caller.tenant, input.name, null);
      if (await tx.get("SELECT id FROM projects WHERE tenant_id = ? AND key = ?", caller.tenant, key)) {
        throw new OrchestraError("key_taken", `another project has the key ${key}`);
      }
      const now = this.time();
      await tx.run(
        `INSERT INTO projects (id, tenant_id, name, key, owner_user_id, client_project_id, kind, tracking_mode, state, version, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, 'project', 'simple', 'active', 1, ?, ?)`,
        id, caller.tenant, input.name, key, caller.id, client, now, now,
      );
      await tx.run(
        "INSERT INTO project_members (project_id, user_id, role, added_by, added_at, updated_at) VALUES (?, ?, 'owner', ?, ?, ?)",
        id, caller.id, caller.id, now, now,
      );
      await tx.run("INSERT INTO project_settings (project_id, work_return_limit) VALUES (?, 3)", id);
      await this.audit(tx, caller, "project.created", "ok", id, null);
      const row = (await tx.get<ProjectRow>("SELECT * FROM projects WHERE id = ?", id))!;
      return { project: view(row, "owner"), created: true };
    });
  }

  /** Create the caller's private, create-once workspace when they first sign in. */
  async ensureWorkspace(caller: Caller): Promise<Project> {
    const id = projectId(caller.tenant, caller.id, WORKSPACE_CLIENT_PROJECT_ID);
    return this.db.tx(async (tx) => {
      const existing = await tx.get<ProjectRow>(
        "SELECT * FROM projects WHERE tenant_id = ? AND owner_user_id = ? AND kind = 'workspace'",
        caller.tenant, caller.id,
      );
      if (existing) {
        const { role } = await this.access(tx, caller, existing.id);
        return view(existing, role);
      }
      const keyCollision = await tx.get<{ id: string }>(
        "SELECT id FROM projects WHERE tenant_id = ? AND owner_user_id = ? AND client_project_id = ?",
        caller.tenant, caller.id, WORKSPACE_CLIENT_PROJECT_ID,
      );
      if (keyCollision) throw new OrchestraError("conflict", "the workspace create-once key is already in use");
      const now = this.time();
      await tx.run(
        `INSERT INTO projects (id, tenant_id, name, owner_user_id, client_project_id, kind, tracking_mode, state, version, created_at, updated_at)
         VALUES (?, ?, 'Workspace', ?, ?, 'workspace', 'simple', 'active', 1, ?, ?)`,
        id, caller.tenant, caller.id, WORKSPACE_CLIENT_PROJECT_ID, now, now,
      );
      await tx.run(
        "INSERT INTO project_members (project_id, user_id, role, added_by, added_at, updated_at) VALUES (?, ?, 'owner', ?, ?, ?)",
        id, caller.id, caller.id, now, now,
      );
      await tx.run("INSERT INTO project_settings (project_id, work_return_limit) VALUES (?, 3)", id);
      await this.audit(tx, caller, "project.created", "ok", id, null);
      const row = (await tx.get<ProjectRow>("SELECT * FROM projects WHERE id = ?", id))!;
      return view(row, "owner");
    });
  }


  async listProjects(caller: Caller, state: "active" | "archived" | "all" = "active"): Promise<Project[]> {
    const rows = await this.db.all<ProjectRow>(
      `SELECT p.*, m.role AS role FROM projects p JOIN project_members m ON m.project_id = p.id AND m.user_id = ?
       WHERE p.tenant_id = ? AND (? = 'all' OR p.state = ?) ORDER BY CASE p.kind WHEN 'workspace' THEN 0 ELSE 1 END, p.created_at, p.id LIMIT ${LIMITS.maxList}`,
      caller.id, caller.tenant, state, state,
    );
    return rows.map((row) => view(row, row.role as Role));
  }


  async getProject(caller: Caller, id: string): Promise<Project> {
    const { row, role } = await this.access(this.db, caller, id);
    return view(row, role);
  }

  /** Any project member may read the bindings; another project's keys remain indistinguishable from missing. */
  async listProjectRepos(caller: Caller, id: string): Promise<ProjectRepo[]> {
    return this.db.tx(async (tx) => {
      await this.access(tx, caller, id);
      const rows = await tx.all<ProjectRepoRow>(
        "SELECT project_id, repo_key, base_branch, default_branch, verified, position, added_by, added_at FROM project_repos WHERE project_id = ? ORDER BY position, added_at, repo_key",
        id,
      );
      return rows.map(repoView);
    });
  }

  /** V4 `repo.bind` (`git.admin`): owners add bindings; URLs are normalized before storage or audit. */
  async addProjectRepo(
    caller: Caller,
    id: string,
    input: { repo: string; baseBranch?: string },
    checkRepo?: (repo: string) => Promise<{ login: "ok" | "missing"; reachable: boolean; defaultBranch: string | null }>,
  ): Promise<ProjectRepo> {
    const { row: project } = await this.require(this.db, caller, id, "admin", "add a repository");
    if (project.kind === "workspace") return this.deny(caller, new OrchestraError("invalid_state", "a workspace cannot bind an external repository"), "repo.bind", id, null);
    const repo = cleanRepoKey(input.repo);
    if (!repo) return this.deny(caller, new OrchestraError("invalid_input", "repo must be a key or a supported git URL"), "repo.bind", id, null);
    const baseBranch = input.baseBranch === undefined || input.baseBranch === "" ? null : input.baseBranch;
    if (baseBranch !== null && (baseBranch.length > 255 || /[\u0000-\u001f\u007f-\u009f]/.test(baseBranch) || !baseBranch.trim())) {
      return this.deny(caller, new OrchestraError("invalid_input", "the base branch must have at most 255 characters and no control character"), "repo.bind", id, repo);
    }
    let defaultBranch: string | null = null;
    let verified = false;
    if (checkRepo) {
      let check: { login: "ok" | "missing"; reachable: boolean; defaultBranch: string | null };
      try {
        check = await checkRepo(repo);
      } catch (error) {
        if (error instanceof OrchestraError) return this.deny(caller, error, "repo.bind", id, repo);
        throw error;
      }
      if (check.login === "missing") {
        return this.deny(caller, new OrchestraError("git_login_missing", "Sign in to the Git host in Sand before adding this repository."), "repo.bind", id, repo);
      }
      if (!check.reachable) {
        return this.deny(caller, new OrchestraError("repo_unreachable", "Sand cannot reach this repository with your Git login."), "repo.bind", id, repo);
      }
      defaultBranch = check.defaultBranch;
      verified = true;
    }
    const result = await this.db.tx(async (tx) => {
      const { row: project } = await this.access(tx, caller, id);
      if (project.state !== "active") throw new OrchestraError("invalid_state", "the project is archived");
      const existing = await tx.get<{ repo_key: string }>(
        "SELECT repo_key FROM project_repos WHERE project_id = ? AND lower(repo_key) = lower(?)",
        id, repo,
      );
      if (existing) return new OrchestraError("conflict", "this repository is already in the project");
      const count = await tx.get<{ n: number }>("SELECT COUNT(*) AS n FROM project_repos WHERE project_id = ?", id);
      if (Number(count?.n ?? 0) >= MAX_REPOS) {
        return new OrchestraError("limit_reached", `a project can have at most ${MAX_REPOS} repositories`);
      }
      const last = await tx.get<{ position: number | null }>("SELECT MAX(position) AS position FROM project_repos WHERE project_id = ?", id);
      const position = Number(last?.position ?? -1) + 1;
      const addedAt = this.time();
      await tx.run(
        "INSERT INTO project_repos (project_id, repo_key, base_branch, default_branch, verified, position, added_by, added_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        id, repo, baseBranch, defaultBranch, verified ? 1 : 0, position, caller.id, addedAt,
      );
      await this.audit(tx, caller, "repo.bound", "ok", id, repo, baseBranch === null ? {} : { baseBranch });
      return repoView({ project_id: id, repo_key: repo, base_branch: baseBranch, default_branch: defaultBranch, verified: verified ? 1 : 0, position, added_by: caller.id, added_at: addedAt });
    });
    if (result instanceof OrchestraError) return this.deny(caller, result, "repo.bind", id, repo);
    return result;
  }

  /** Existing canonical keys for an owner-only repository discovery request. */
  async projectRepoKeysForOwner(caller: Caller, id: string): Promise<string[]> {
    await this.require(this.db, caller, id, "admin", "list available repositories");
    const rows = await this.db.all<{ repo_key: string }>(
      "SELECT repo_key FROM project_repos WHERE project_id = ?",
      id,
    );
    return rows.map((row) => row.repo_key);
  }

  /** V4 `repo.remove` (`git.admin`): a key outside this project is `not_found`. */
  async removeProjectRepo(caller: Caller, id: string, repo: string): Promise<void> {
    await this.require(this.db, caller, id, "admin", "remove a repository");
    if (!isRepoKey(repo)) return this.deny(caller, new OrchestraError("invalid_input", "the repository key is not valid"), "repo.remove", id, null);
    await this.db.tx(async (tx) => {
      const { row: project } = await this.access(tx, caller, id);
      if (project.state !== "active") throw new OrchestraError("invalid_state", "the project is archived");
      const binding = await tx.get<{ repo_key: string }>("SELECT repo_key FROM project_repos WHERE project_id = ? AND repo_key = ?", id, repo);
      if (!binding) throw new OrchestraError("not_found", "no such repository in this project");
      await tx.run("DELETE FROM project_repos WHERE project_id = ? AND repo_key = ?", id, repo);
      await this.audit(tx, caller, "repo.removed", "ok", id, repo);
    });
  }

  /** PRJ-15. Error order (V4 P-B6): not_found, forbidden, invalid_input, secret_detected, invalid_state, then the no-op. */
  /** Workspace names stay fixed so every view calls it Workspace. */
  async renameProject(caller: Caller, id: string, name: string): Promise<Project> {
    await this.require(this.db, caller, id, "admin", "rename the project");
    this.checkName(name);
    return this.db.tx(async (tx) => {
      const { row, role } = await this.access(tx, caller, id);
      if (row.state !== "active") throw new OrchestraError("invalid_state", "the project is archived");
      if (row.kind === "workspace") throw new OrchestraError("invalid_state", "a workspace is always named Workspace");
      if (row.name === name) return view(row, role);
      // The key stays: only the name changes.
      await this.checkNameFree(tx, caller.tenant, name, id);
      const now = this.time();
      await tx.run("UPDATE projects SET name = ?, version = version + 1, updated_at = ? WHERE id = ?", name, now, id);
      await this.audit(tx, caller, "project.updated", "ok", id, null, { fields: "name" });
      return view((await tx.get<ProjectRow>("SELECT * FROM projects WHERE id = ?", id))!, role);
    });
  }


  /** How the project tracks work. Only an owner; not on an archived project. The work items keep their states. */
  async setTrackingMode(caller: Caller, id: string, mode: TrackingMode): Promise<Project> {
    if (!(TRACKING_MODES as readonly string[]).includes(mode)) throw new OrchestraError("invalid_input", "the tracking mode is threads, simple or workflow");
    await this.require(this.db, caller, id, "admin", "change the tracking mode");
    return this.db.tx(async (tx) => {
      const { row, role } = await this.access(tx, caller, id);
      if (row.state !== "active") throw new OrchestraError("invalid_state", "the project is archived");
      if (view(row, role).trackingMode === mode) return view(row, role);
      const now = this.time();
      await tx.run("UPDATE projects SET tracking_mode = ?, version = version + 1, updated_at = ? WHERE id = ?", mode, now, id);
      await this.audit(tx, caller, "project.updated", "ok", id, null, { fields: "tracking_mode", trackingMode: mode });
      return view((await tx.get<ProjectRow>("SELECT * FROM projects WHERE id = ?", id))!, role);
    });
  }

  /**
   * The preferences of the caller: the defaults and the values per project. Values that are no longer valid are left
   * out, and so are projects the caller no longer sees.
   */
  async getPreferences(caller: Caller): Promise<PreferenceDocument> {
    const rows = await this.db.all<{ project_id: string; key: string; value: string }>(
      `SELECT pp.project_id, pp.key, pp.value FROM person_preferences pp
       WHERE pp.tenant_id = ? AND pp.user_id = ? AND (pp.project_id = '' OR EXISTS (
         SELECT 1 FROM project_members m JOIN projects p ON p.id = m.project_id
         WHERE m.project_id = pp.project_id AND m.user_id = pp.user_id AND p.tenant_id = pp.tenant_id))
       ORDER BY pp.project_id, pp.key`,
      caller.tenant, caller.id,
    );
    const raw: Record<string, Record<string, unknown>> = {};
    for (const row of rows) {
      let value: unknown;
      try {
        value = JSON.parse(row.value);
      } catch {
        continue;
      }
      (raw[row.project_id] ??= {})[row.key] = value;
    }
    const projects: PreferenceDocument["projects"] = {};
    for (const [project, values] of Object.entries(raw)) {
      if (project === "") continue;
      const valid = validPreferences(values);
      if (Object.keys(valid).length > 0) projects[project] = valid;
    }
    return { defaults: validPreferences(raw[""]), projects };
  }

  /** Set or clear preferences of the caller: the defaults, or the values in one project the caller sees (else not_found). */
  async setPreferences(caller: Caller, body: SetPreferencesBody): Promise<PreferenceDocument> {
    const project = body.projectId ?? "";
    const values = body.values as Record<string, unknown>;
    for (const key of Object.keys(values)) {
      if (!(PREFERENCE_KEYS as string[]).includes(key)) throw new OrchestraError("invalid_input", `no preference ${key}`);
      const value = values[key];
      if (value !== null && value !== undefined && preferenceValue(key as (typeof PREFERENCE_KEYS)[number], value) === undefined) {
        throw new OrchestraError("invalid_input", `the value of ${key} is not valid`);
      }
    }
    await this.db.tx(async (tx) => {
      if (project) await this.access(tx, caller, project);
      const now = this.time();
      for (const key of PREFERENCE_KEYS) {
        if (!(key in values) || values[key] === undefined) continue;
        if (values[key] === null) {
          await tx.run(
            "DELETE FROM person_preferences WHERE tenant_id = ? AND user_id = ? AND project_id = ? AND key = ?",
            caller.tenant, caller.id, project, key,
          );
        } else {
          await tx.run(
            `INSERT INTO person_preferences (tenant_id, user_id, project_id, key, value, updated_at) VALUES (?, ?, ?, ?, ?, ?)
             ON CONFLICT (tenant_id, user_id, project_id, key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
            caller.tenant, caller.id, project, key, JSON.stringify(values[key]), now,
          );
        }
      }
    });
    return this.getPreferences(caller);
  }

  /** PRJ-5, PRJ-6, PRJ-7. */
  async archiveProject(caller: Caller, id: string, reason: ArchiveReason): Promise<Project> {
    await this.require(this.db, caller, id, "admin", "archive the project");
    return this.db.tx(async (tx) => {
      const { row, role } = await this.access(tx, caller, id);
      if (row.kind === "workspace") throw new OrchestraError("invalid_state", "a workspace cannot be archived");
      if (row.state !== "active") throw new OrchestraError("invalid_state", "the project is archived");
      const now = this.time();
      await tx.run(
        "UPDATE projects SET state = 'archived', version = version + 1, updated_at = ?, archived_at = ?, archive_reason = ? WHERE id = ?",
        now, now, reason, id,
      );
      await revokeProject(tx, id, "project_archived", now);
      await this.audit(tx, caller, "project.archived", "ok", id, null, { reason });
      return view((await tx.get<ProjectRow>("SELECT * FROM projects WHERE id = ?", id))!, role);
    });
  }

  /** Viewer and up (V4 `GET /projects/{id}/members`). */
  async listMembers(caller: Caller, id: string): Promise<Member[]> {
    const { row } = await this.access(this.db, caller, id);
    const rows = await this.db.all<MemberRow>(
      `SELECT m.user_id, m.role, m.added_at, u.login FROM project_members m LEFT JOIN users u ON u.id = m.user_id
       WHERE m.project_id = ? ORDER BY m.added_at, m.user_id`,
      id,
    );
    return rows.map((m) => ({
      userId: m.user_id,
      role: m.role as Role,
      login: m.login ?? null,
      you: m.user_id === caller.id,
      creator: m.user_id === row.owner_user_id,
      addedAt: m.added_at,
    }));
  }

  /**
   * The user id of a person to add: an id as given, or the id of a person that signed in once with this login.
   * A login that no one has is `not_found` (V4: `unknown_grantee`).
   */
  async resolveUser(caller: Caller, projectId: string, ref: string): Promise<string> {
    // Only an owner of the project may look up a sign-in name: a viewer learns nothing about who signed in.
    await this.require(this.db, caller, projectId, "admin", "change a member");
    if (!ref.includes("@")) return ref;
    const row = await this.db.get<{ id: string }>(
      "SELECT id FROM users WHERE tenant_id = ? AND lower(login) = lower(?)",
      caller.tenant, ref,
    );
    if (!row) throw new OrchestraError("not_found", "no person with this sign-in name has signed in to Orchestra");
    return row.id;
  }

  /** Add a member or change a role (V4 `PATCH /projects/{id}/members/{accountId}`; adding is by id, invites come later). */
  async setMember(caller: Caller, id: string, userId: string, role: Role): Promise<Member> {
    await this.require(this.db, caller, id, "admin", "change a member");
    const result = await this.db.tx(async (tx) => {
      const { row } = await this.access(tx, caller, id);
      if (row.state !== "active") throw new OrchestraError("invalid_state", "the project is archived");
      if (row.kind === "workspace") return new OrchestraError("invalid_state", "a workspace cannot have additional members");

      const current = await tx.get<{ role: string; added_at: string }>(
        "SELECT role, added_at FROM project_members WHERE project_id = ? AND user_id = ?",
        id, userId,
      );
      if (role !== "owner") {
        // The account that made the project is an owner that cannot be demoted (V4 MemberRoutes, last_owner).
        if (userId === row.owner_user_id) return new OrchestraError("last_owner", "the creator of the project stays an owner");
        if (current?.role === "owner" && (await this.owners(tx, id)) < 2) {
          return new OrchestraError("last_owner", "the last owner cannot be demoted");
        }
      }
      const now = this.time();
      if (current) {
        if (current.role !== role) {
          await tx.run("UPDATE project_members SET role = ?, updated_at = ? WHERE project_id = ? AND user_id = ?", role, now, id, userId);
        }
      } else {
        await tx.run(
          "INSERT INTO project_members (project_id, user_id, role, added_by, added_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
          id, userId, role, caller.id, now, now,
        );
      }
      await this.audit(tx, caller, "project_member.role_set", "ok", id, userId, { role });
      const login = await tx.get<{ login: string }>("SELECT login FROM users WHERE id = ?", userId);
      return {
        userId, role, login: login?.login ?? null, you: userId === caller.id, creator: userId === row.owner_user_id,
        addedAt: current?.added_at ?? now,
      } satisfies Member;
    });
    if (result instanceof OrchestraError) return this.deny(caller, result, "set_role", id, userId);
    return result;
  }

  /** V4 `DELETE /projects/{id}/members/{accountId}`. */
  async removeMember(caller: Caller, id: string, userId: string): Promise<void> {
    await this.require(this.db, caller, id, "admin", "remove a member");
    const refusal = await this.db.tx(async (tx) => {
      const { row } = await this.access(tx, caller, id);
      if (row.state !== "active") throw new OrchestraError("invalid_state", "the project is archived");
      if (row.kind === "workspace") return new OrchestraError("invalid_state", "a workspace cannot have additional members");

      if (userId === row.owner_user_id) return new OrchestraError("last_owner", "the creator of the project cannot be removed");
      const current = await tx.get<{ role: string }>("SELECT role FROM project_members WHERE project_id = ? AND user_id = ?", id, userId);
      if (!current) throw new OrchestraError("not_found", "no such member");
      if (current.role === "owner" && (await this.owners(tx, id)) < 2) {
        return new OrchestraError("last_owner", "the last owner cannot be removed");
      }
      await tx.run("DELETE FROM project_members WHERE project_id = ? AND user_id = ?", id, userId);
      await this.audit(tx, caller, "project_member.removed", "ok", id, userId);
      return null;
    });
    if (refusal) await this.deny(caller, refusal, "remove", id, userId);
  }

  private async owners(tx: Tx, id: string): Promise<number> {
    const row = await tx.get<{ n: number }>("SELECT COUNT(*) AS n FROM project_members WHERE project_id = ? AND role = 'owner'", id);
    return Number(row?.n ?? 0);
  }

  /** The audit rows of a project, oldest first. For tests and a later admin view. */
  async auditOf(projectId: string): Promise<{ actor: string; action: string; result: string; target: string | null; details: string }[]> {
    return this.db.all("SELECT actor, action, result, target, details FROM audit WHERE project_id = ? ORDER BY at, id", projectId);
  }
}
