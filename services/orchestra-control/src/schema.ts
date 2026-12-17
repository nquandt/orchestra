/**
 * The tables of orchestra-control, on SQLite (a file, db.ts, or sqliteless, db-libsql.ts), as in sand: a list of
 * idempotent statements that runs at each start. A later version adds statements at the end (a new table rather than an
 * ALTER TABLE where it can); it never edits one that a deploy has run. The one exception is a table that
 * a version drops: its statements leave this list, and a numbered step exports its rows, then drops it (archive.ts).
 *
 * Orchestra has its own database. It holds no sand data: a sand session is, in later slices, an opaque id here.
 */
import { deriveProjectKey, projectKeyWithSuffix } from "@orchestra/orchestra-contract";
import type { Db } from "./db.ts";

const STATEMENTS = [
  // The people that signed in once. The login is for people to read; the id (Entra object ID) is the key.
  `CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, login TEXT NOT NULL, first_seen_at TEXT NOT NULL, last_seen_at TEXT NOT NULL)`,
  // V4 project record (src/Orchestra.Projects/Contracts/ProjectsTypes.cs) and its Postgres keys (docs/blocks/projects.md
  // section 6): a unique key on account and client project id for the retry (PRJ-4, PRJ-9), an index for the list (PRJ-12).
  `CREATE TABLE IF NOT EXISTS projects (
    id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, name TEXT NOT NULL, owner_user_id TEXT NOT NULL,
    client_project_id TEXT NOT NULL, state TEXT NOT NULL, version INTEGER NOT NULL,
    created_at TEXT NOT NULL, updated_at TEXT NOT NULL, archived_at TEXT, archive_reason TEXT)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS projects_client ON projects (tenant_id, owner_user_id, client_project_id)`,
  `CREATE INDEX IF NOT EXISTS projects_owner ON projects (tenant_id, owner_user_id, state, created_at, id)`,
  // The role of a person on a project (V4: a grant of the identity block, ProjectRights.SetRoleAsync). One row for each
  // person; the creator has a row with the role owner. A plain table, not a generic grant store (audit 2.2: no generic KV).
  `CREATE TABLE IF NOT EXISTS project_members (
    project_id TEXT NOT NULL, user_id TEXT NOT NULL, role TEXT NOT NULL, added_by TEXT NOT NULL, added_at TEXT NOT NULL,
    updated_at TEXT NOT NULL, PRIMARY KEY (project_id, user_id))`,
  `CREATE INDEX IF NOT EXISTS project_members_user ON project_members (user_id, project_id)`,
  // Append only. Written in the same transaction as the change (V4 PRJ-8, PRJ-14). Ids and codes, never a project name.
  `CREATE TABLE IF NOT EXISTS audit (
    id TEXT PRIMARY KEY, at TEXT NOT NULL, actor TEXT NOT NULL, action TEXT NOT NULL, result TEXT NOT NULL,
    project_id TEXT, target TEXT, details TEXT NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS audit_project ON audit (project_id, at)`,
  // Settings that were not part of the project record at its creation; missing legacy rows use the documented defaults.
  `CREATE TABLE IF NOT EXISTS project_settings (
    project_id TEXT PRIMARY KEY, work_return_limit INTEGER NOT NULL)`,
  // Slice 5 work records. Keep these statements additive for existing databases.
  `CREATE TABLE IF NOT EXISTS work_items (
    id TEXT PRIMARY KEY, project_id TEXT NOT NULL, title TEXT NOT NULL, description TEXT NOT NULL,
    state TEXT NOT NULL, priority INTEGER NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
    version INTEGER NOT NULL, claim_holder TEXT, claim_number INTEGER NOT NULL, claim_until TEXT,
    returns INTEGER NOT NULL, parked_reason TEXT, cause TEXT NOT NULL, client_item_id TEXT NOT NULL,
    last_claim_holder TEXT)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS work_items_client ON work_items (project_id, client_item_id)`,
  `CREATE INDEX IF NOT EXISTS work_items_project_state ON work_items (project_id, state, created_at, id)`,
  `CREATE INDEX IF NOT EXISTS work_items_queue ON work_items (project_id, state, priority, created_at, id)`,
  `CREATE TABLE IF NOT EXISTS work_deps (
    item_id TEXT NOT NULL, depends_on_id TEXT NOT NULL, PRIMARY KEY (item_id, depends_on_id))`,
  `CREATE INDEX IF NOT EXISTS work_deps_target ON work_deps (depends_on_id, item_id)`,
  `CREATE TABLE IF NOT EXISTS work_transitions (
    id TEXT PRIMARY KEY, item_id TEXT NOT NULL, "from" TEXT, "to" TEXT NOT NULL,
    cause TEXT NOT NULL, actor TEXT NOT NULL, at TEXT NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS work_transitions_item ON work_transitions (item_id, at, id)`,
  `CREATE TABLE IF NOT EXISTS work_timeouts (
    item_id TEXT PRIMARY KEY, reason TEXT NOT NULL, since TEXT NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS work_timeouts_since ON work_timeouts (since, item_id)`,
  // Dispatch settings keep their defaults in code so existing projects need no backfill.
  `CREATE TABLE IF NOT EXISTS dispatch_settings (
    project_id TEXT PRIMARY KEY, pickup TEXT NOT NULL, cap INTEGER NOT NULL, retry_limit INTEGER NOT NULL,
    backoff_start_ms INTEGER NOT NULL, start_limit_ms INTEGER NOT NULL, version INTEGER NOT NULL)`,
  // The person who last made an item ready (or created it before an automatic promotion).
  `CREATE TABLE IF NOT EXISTS work_dispatch_requesters (
    item_id TEXT PRIMARY KEY, user_id TEXT NOT NULL, updated_at TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS dispatches (
    id TEXT PRIMARY KEY, project_id TEXT NOT NULL, item_id TEXT NOT NULL, state TEXT NOT NULL, result TEXT,
    tries INTEGER NOT NULL, next_at TEXT, session_id TEXT, prompt_id TEXT, claim_number INTEGER,
    requested_by TEXT NOT NULL, start_limit_ms INTEGER NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, version INTEGER NOT NULL)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS dispatches_open_item ON dispatches (item_id) WHERE state <> 'settled'`,
  `CREATE INDEX IF NOT EXISTS dispatches_project_state ON dispatches (project_id, state, created_at, id)`,
  `CREATE INDEX IF NOT EXISTS dispatches_due ON dispatches (state, next_at, updated_at)`,
  `CREATE TABLE IF NOT EXISTS dispatch_runs (
    dispatch_id TEXT NOT NULL, try_number INTEGER NOT NULL, session_id TEXT NOT NULL,
    started_at TEXT NOT NULL, ended_at TEXT, end_code TEXT, PRIMARY KEY (dispatch_id, try_number))`,
  `CREATE INDEX IF NOT EXISTS dispatch_runs_open ON dispatch_runs (ended_at, dispatch_id)`,
  `CREATE TABLE IF NOT EXISTS dispatch_transitions (
    id TEXT PRIMARY KEY, dispatch_id TEXT NOT NULL, "from" TEXT, "to" TEXT NOT NULL,
    cause TEXT NOT NULL, actor TEXT NOT NULL, at TEXT NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS dispatch_transitions_dispatch ON dispatch_transitions (dispatch_id, at, id)`,
  `CREATE TABLE IF NOT EXISTS work_submissions (
    item_id TEXT PRIMARY KEY, output_kind TEXT NOT NULL, output_ref TEXT NOT NULL, submitted_at TEXT NOT NULL)`,
  // The single Orchestra event consumer resumes from this Sand feed cursor after restarts.
  `CREATE TABLE IF NOT EXISTS dispatch_event_cursor (
    id INTEGER PRIMARY KEY CHECK (id = 1), cursor BIGINT NOT NULL)`,
  `INSERT INTO dispatch_event_cursor (id, cursor) VALUES (1, 0) ON CONFLICT (id) DO NOTHING`,
  // Slice 8 project repository bindings. Keep the table append-only with respect to deployed statements.
  `CREATE TABLE IF NOT EXISTS project_repos (
    project_id TEXT NOT NULL, repo_key TEXT NOT NULL, base_branch TEXT, position INTEGER NOT NULL,
    added_by TEXT NOT NULL, added_at TEXT NOT NULL, UNIQUE (project_id, repo_key))`,
  `CREATE INDEX IF NOT EXISTS project_repos_order ON project_repos (project_id, position, added_at, repo_key)`,
  `ALTER TABLE project_repos ADD COLUMN default_branch TEXT`,
  `ALTER TABLE project_repos ADD COLUMN verified INTEGER NOT NULL DEFAULT 0`,
  // Session links keep Sand's opaque session ids and person-owned work associations in Orchestra only.
  `CREATE TABLE IF NOT EXISTS work_sessions (
    session_id TEXT PRIMARY KEY, project_id TEXT NOT NULL, item_id TEXT NOT NULL, sandbox_name TEXT NOT NULL,
    linked_at TEXT NOT NULL, linked_by TEXT NOT NULL, role TEXT NOT NULL, status TEXT NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS work_sessions_item ON work_sessions (item_id, linked_at, session_id)`,
  `CREATE INDEX IF NOT EXISTS work_sessions_project ON work_sessions (project_id, linked_at, session_id)`,
  // Agent channel receipts, comments and project memory are additive and idempotent.
  // 5.1.0: agent_intents (unused since the offline intent channel was removed) is no longer made here. A store that has
  // it exports its rows to the archive, then drops it (archive.ts, DROPPED_TABLES).
  `CREATE TABLE IF NOT EXISTS work_comments (
    id TEXT PRIMARY KEY, project_id TEXT NOT NULL, item_id TEXT NOT NULL, user_id TEXT NOT NULL,
    session_id TEXT NOT NULL, client_id TEXT NOT NULL, text TEXT NOT NULL, created_at TEXT NOT NULL,
    UNIQUE (session_id, client_id))`,
  `CREATE INDEX IF NOT EXISTS work_comments_item ON work_comments (project_id, item_id, created_at, id)`,
  `CREATE TABLE IF NOT EXISTS project_memory_entries (
    id TEXT PRIMARY KEY, project_id TEXT NOT NULL, user_id TEXT NOT NULL, session_id TEXT NOT NULL,
    client_id TEXT NOT NULL, text TEXT NOT NULL, created_at TEXT NOT NULL,
    UNIQUE (project_id, session_id, client_id))`,
  `CREATE INDEX IF NOT EXISTS project_memory_order ON project_memory_entries (project_id, created_at, id)`,
  `CREATE TABLE IF NOT EXISTS agent_work_links (
    project_id TEXT NOT NULL, item_id TEXT NOT NULL, person_id TEXT NOT NULL, session_id TEXT NOT NULL,
    linked_at TEXT NOT NULL, PRIMARY KEY (session_id, item_id))`,
  `CREATE INDEX IF NOT EXISTS agent_work_links_item ON agent_work_links (project_id, item_id, session_id)`,
  // Private, person-owned project leads and their durable delegation receipts.
  `CREATE TABLE IF NOT EXISTS leads (
    id TEXT PRIMARY KEY, project_id TEXT NOT NULL, owner_kind TEXT NOT NULL, owner_user_id TEXT NOT NULL,
    model TEXT, auto_start INTEGER NOT NULL, max_live_per_thread INTEGER NOT NULL, max_live INTEGER NOT NULL,
    daily_limit INTEGER NOT NULL, version INTEGER NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
    UNIQUE (project_id, owner_kind, owner_user_id))`,
  `CREATE INDEX IF NOT EXISTS leads_project_owner ON leads (project_id, owner_user_id)`,
  `CREATE TABLE IF NOT EXISTS lead_threads (
    id TEXT PRIMARY KEY, lead_id TEXT NOT NULL, project_id TEXT NOT NULL, client_thread_id TEXT NOT NULL,
    title TEXT NOT NULL, session_id TEXT, sandbox_name TEXT, work_item_id TEXT NOT NULL, state TEXT NOT NULL,
    model TEXT, initial_prompt TEXT NOT NULL, first_prompt_id TEXT, next_attempt_at TEXT,
    created_at TEXT NOT NULL, last_activity_at TEXT NOT NULL,
    UNIQUE (lead_id, client_thread_id))`,
  `CREATE INDEX IF NOT EXISTS lead_threads_owner ON lead_threads (lead_id, created_at, id)`,
  `CREATE TABLE IF NOT EXISTS lead_delegations (
    id TEXT PRIMARY KEY, thread_id TEXT NOT NULL, title TEXT NOT NULL, work_item_id TEXT NOT NULL,
    prompt TEXT NOT NULL, model TEXT, report_mode TEXT NOT NULL, state TEXT NOT NULL, child_session_id TEXT,
    child_prompt_id TEXT, result_state TEXT, result_summary TEXT, rollup_state TEXT, rollup_due_at TEXT,
    next_attempt_at TEXT, created_at TEXT NOT NULL, started_at TEXT, ended_at TEXT)`,
  `CREATE INDEX IF NOT EXISTS lead_delegations_thread_state ON lead_delegations (thread_id, state, created_at, id)`,
  `CREATE INDEX IF NOT EXISTS lead_delegations_project_day ON lead_delegations (created_at, state)`,
  // 5.1.0: lead_intents, as agent_intents above (archive.ts).
  `CREATE TABLE IF NOT EXISTS lead_event_receipts (
    event_cursor BIGINT PRIMARY KEY, session_id TEXT NOT NULL, event_type TEXT NOT NULL, handled_at TEXT NOT NULL)`,
  // 5.1.0: lead_item_receipts (the transcript scan for intents), as agent_intents above (archive.ts).
  `CREATE TABLE IF NOT EXISTS lead_rollup_batches (
    id TEXT PRIMARY KEY, thread_id TEXT NOT NULL, client_request_id TEXT NOT NULL, state TEXT NOT NULL,
    created_at TEXT NOT NULL, sent_at TEXT, UNIQUE (thread_id, client_request_id))`,
  // Agent tool capabilities (capabilities.ts): one row for each Sand session that Orchestra starts (a lead thread, a
  // delegated child, a dispatch try). The id comes from the kind, the ref and the Sand client request id of the try.
  `CREATE TABLE IF NOT EXISTS agent_capabilities (
    id TEXT PRIMARY KEY, kind TEXT NOT NULL, ref_id TEXT NOT NULL, project_id TEXT NOT NULL, person_id TEXT NOT NULL,
    thread_id TEXT, item_id TEXT, attempt TEXT NOT NULL, sand_session_id TEXT, tools TEXT NOT NULL,
    expires_at TEXT NOT NULL, revoked_at TEXT, revoke_reason TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS agent_capabilities_ref ON agent_capabilities (kind, ref_id, created_at, id)`,
  `CREATE INDEX IF NOT EXISTS agent_capabilities_session ON agent_capabilities (sand_session_id)`,
  `CREATE INDEX IF NOT EXISTS agent_capabilities_project ON agent_capabilities (project_id, revoked_at)`,
  `CREATE INDEX IF NOT EXISTS agent_capabilities_thread ON agent_capabilities (thread_id)`,
  // Receipts of the agent write tools: (capability, clientId) is the idempotency key.
  `CREATE TABLE IF NOT EXISTS agent_tool_receipts (
    capability_id TEXT NOT NULL, client_id TEXT NOT NULL, tool TEXT NOT NULL, payload_hash TEXT NOT NULL,
    status TEXT NOT NULL, result TEXT, created_at TEXT NOT NULL, completed_at TEXT,
    PRIMARY KEY (capability_id, client_id))`,
  // 5.1.0: the numbered steps that run once (archive.ts: a table drop after its export). One row for each step.
  `CREATE TABLE IF NOT EXISTS migrations (
    id TEXT PRIMARY KEY, applied_at TEXT NOT NULL, details TEXT NOT NULL)`,
  // 5.1.0: the wake pings (wake.ts): the last ping to each product, and the last that it answered.
  `CREATE TABLE IF NOT EXISTS wake_state (
    product TEXT PRIMARY KEY, last_ping_at TEXT NOT NULL, last_ok_at TEXT)`,
  // The open requests of the agents in the Sand sessions of Orchestra (sand-requests.ts), from the request rows of the
  // Sand event feed. One row for each open request; the answer, the cancel or the end of the session deletes it.
  // `ref_kind`: dispatch, thread or delegation; `ref_id`: its id.
  `CREATE TABLE IF NOT EXISTS sand_requests (
    session_id TEXT NOT NULL, request_id TEXT NOT NULL, kind TEXT NOT NULL, ref_kind TEXT NOT NULL, ref_id TEXT NOT NULL,
    opened_at TEXT NOT NULL, escalated_at TEXT, parked_at TEXT, PRIMARY KEY (session_id, request_id))`,
  `CREATE INDEX IF NOT EXISTS sand_requests_ref ON sand_requests (ref_kind, ref_id, opened_at)`,
  // The branch rule of a dispatch session: the `branchPrefix` and the `repositories` of the Sand session policy
  // (`push-branch`) that Orchestra sent at create. `repositories` is a JSON array of repository keys. Sand 0.35.0 does
  // not report the branch or the pull request of a session, so the submission shows this rule (work.ts).
  `CREATE TABLE IF NOT EXISTS session_branches (
    session_id TEXT PRIMARY KEY, item_id TEXT NOT NULL, branch_prefix TEXT NOT NULL, repositories TEXT NOT NULL,
    created_at TEXT NOT NULL)`,
  // The pull requests that the Sand sessions of Orchestra opened (sand-pull-requests.ts; Sand: the release after
  // 0.35.0): from the rows `pull_request.opened` of the event feed and from the session snapshot. One row for each
  // session, repository and number. `url` is always `https:`. `draft`: 1, 0 or NULL (not known). `ref_kind` and
  // `ref_id`: the dispatch, thread or delegation of the session, from its labels.
  `CREATE TABLE IF NOT EXISTS session_pull_requests (
    session_id TEXT NOT NULL, repository TEXT NOT NULL, number INTEGER NOT NULL, host TEXT NOT NULL, url TEXT NOT NULL,
    head TEXT, base TEXT, draft INTEGER, ref_kind TEXT, ref_id TEXT, opened_at TEXT NOT NULL, updated_at TEXT NOT NULL,
    PRIMARY KEY (session_id, repository, number))`,
  // Phase A: old projects stay projects; a partial index enforces one workspace per tenant and owner.
  `ALTER TABLE projects ADD COLUMN kind TEXT NOT NULL DEFAULT 'project' CHECK (kind IN ('project', 'workspace'))`,
  `CREATE UNIQUE INDEX IF NOT EXISTS projects_workspace ON projects (tenant_id, owner_user_id) WHERE kind = 'workspace'`,
  // Phase B: new lead threads are private until their owner shares them with a project.
  `ALTER TABLE lead_threads ADD COLUMN visibility TEXT NOT NULL DEFAULT 'private' CHECK (visibility IN ('private', 'project'))`,
  // The pull requests of a submission of kind `external` (work done outside Orchestra, `POST .../record`; work.ts), as
  // the person gave them. `position`: their order. A `report` submission reads its pull requests from
  // session_pull_requests instead.
  `CREATE TABLE IF NOT EXISTS work_submission_pull_requests (
    item_id TEXT NOT NULL, position INTEGER NOT NULL, repository TEXT NOT NULL, number INTEGER NOT NULL, url TEXT NOT NULL,
    PRIMARY KEY (item_id, position))`,
  // How a project tracks work (threads, simple or workflow). Old projects keep the states and the board: workflow.
  // A new project is made with simple (store.ts).
  `ALTER TABLE projects ADD COLUMN tracking_mode TEXT NOT NULL DEFAULT 'workflow' CHECK (tracking_mode IN ('threads', 'simple', 'workflow'))`,
  // The preferences of one person (@orchestra/orchestra-contract preferences.ts). `project_id` '' holds the defaults;
  // `value` is JSON. Only that person reads and writes the rows.
  `CREATE TABLE IF NOT EXISTS person_preferences (
    tenant_id TEXT NOT NULL, user_id TEXT NOT NULL, project_id TEXT NOT NULL, key TEXT NOT NULL, value TEXT NOT NULL,
    updated_at TEXT NOT NULL, PRIMARY KEY (tenant_id, user_id, project_id, key))`,
  // Overview canvases (canvases.ts, docs/design/overview-canvases.md). `scope`: personal (of `owner_user_id`) or
  // template (published to the project by the owner `owner_user_id`). `document`: the canvas JSON (at most 64 KiB).
  // `author_user_id` and `source` (editor, import, template): who wrote the code of the current version, and how it
  // came. `client_id`: the retry key of a create.
  `CREATE TABLE IF NOT EXISTS canvases (
    id TEXT PRIMARY KEY, project_id TEXT NOT NULL, scope TEXT NOT NULL CHECK (scope IN ('personal', 'template')),
    owner_user_id TEXT NOT NULL, name TEXT NOT NULL, version INTEGER NOT NULL, author_user_id TEXT NOT NULL,
    source TEXT NOT NULL, document TEXT NOT NULL, client_id TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS canvases_project ON canvases (project_id, scope, owner_user_id, created_at, id)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS canvases_client ON canvases (project_id, owner_user_id, client_id) WHERE client_id IS NOT NULL`,
  // Each version of a canvas (the newest 50 are kept).
  `CREATE TABLE IF NOT EXISTS canvas_versions (
    canvas_id TEXT NOT NULL, version INTEGER NOT NULL, name TEXT NOT NULL, author_user_id TEXT NOT NULL, source TEXT NOT NULL,
    document TEXT NOT NULL, created_at TEXT NOT NULL, PRIMARY KEY (canvas_id, version))`,
  // A person's choice on a project: the personal default canvas and the picked template (either may be null).
  `CREATE TABLE IF NOT EXISTS canvas_choices (
    project_id TEXT NOT NULL, user_id TEXT NOT NULL, default_canvas_id TEXT, template_id TEXT, updated_at TEXT NOT NULL,
    PRIMARY KEY (project_id, user_id))`,
  // The template that an owner made the default of the project.
  `CREATE TABLE IF NOT EXISTS canvas_project_defaults (
    project_id TEXT PRIMARY KEY, template_id TEXT NOT NULL, set_by TEXT NOT NULL, updated_at TEXT NOT NULL)`,
  // A person said "Run" for a version of a canvas whose code is from another person or a file.
  `CREATE TABLE IF NOT EXISTS canvas_trust (
    user_id TEXT NOT NULL, canvas_id TEXT NOT NULL, version INTEGER NOT NULL, trusted_at TEXT NOT NULL,
    PRIMARY KEY (user_id, canvas_id, version))`,
  // The small state store of a canvas (`state.save`), for each person: at most 32 keys, each value at most 4 KiB.
  // `canvas_id` is `builtin` for the built-in canvas.
  `CREATE TABLE IF NOT EXISTS canvas_state (
    project_id TEXT NOT NULL, canvas_id TEXT NOT NULL, user_id TEXT NOT NULL, key TEXT NOT NULL, value TEXT NOT NULL,
    updated_at TEXT NOT NULL, PRIMARY KEY (project_id, canvas_id, user_id, key))`,
  // The context of a lead thread that a page started (canvas-lead.ts): `ref_kind` canvas and `ref_id` the canvas.
  // `context` goes before the person's request in the first prompt; `document_hash` is the hash of the canvas document
  // that the last request sent (a later request sends the document again only when it changed).
  `CREATE TABLE IF NOT EXISTS lead_thread_contexts (
    thread_id TEXT PRIMARY KEY, ref_kind TEXT NOT NULL, ref_id TEXT NOT NULL, context TEXT NOT NULL, document_hash TEXT NOT NULL,
    created_at TEXT NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS lead_thread_contexts_ref ON lead_thread_contexts (ref_kind, ref_id, created_at)`,
  // A canvas document that the lead proposed for one person (`user_id`, the owner of the lead) and one personal canvas.
  // Not a version: the person accepts it into the code view and saves it, or rejects it. The newest 10 are kept.
  `CREATE TABLE IF NOT EXISTS canvas_proposals (
    id TEXT PRIMARY KEY, project_id TEXT NOT NULL, canvas_id TEXT NOT NULL, user_id TEXT NOT NULL, thread_id TEXT NOT NULL,
    base_version INTEGER NOT NULL, note TEXT NOT NULL, state TEXT NOT NULL CHECK (state IN ('open', 'accepted', 'rejected')),
    document TEXT NOT NULL, created_at TEXT NOT NULL, decided_at TEXT)`,
  `CREATE INDEX IF NOT EXISTS canvas_proposals_owner ON canvas_proposals (canvas_id, user_id, created_at)`,
  // Person comments use a separate additive table so deployed agent comments keep their NOT NULL session id and key.
  `CREATE TABLE IF NOT EXISTS person_work_comments (
    id TEXT PRIMARY KEY, project_id TEXT NOT NULL, item_id TEXT NOT NULL, user_id TEXT NOT NULL,
    client_comment_id TEXT NOT NULL, text TEXT NOT NULL, created_at TEXT NOT NULL,
    UNIQUE (project_id, user_id, client_comment_id))`,
  `CREATE INDEX IF NOT EXISTS person_work_comments_item ON person_work_comments (project_id, item_id, created_at, id)`,
  // Work labels and accountable assignees (G2): project-owned labels, item links, and nullable assignments.
  `CREATE TABLE IF NOT EXISTS work_labels (
    id TEXT PRIMARY KEY, project_id TEXT NOT NULL, name TEXT NOT NULL COLLATE NOCASE, color TEXT NOT NULL CHECK (color IN ('teal', 'pink')),
    UNIQUE (project_id, name))`,
  `CREATE INDEX IF NOT EXISTS work_labels_project ON work_labels (project_id, name, id)`,
  `CREATE TABLE IF NOT EXISTS work_item_labels (
    item_id TEXT NOT NULL, label_id TEXT NOT NULL, PRIMARY KEY (item_id, label_id))`,
  `CREATE INDEX IF NOT EXISTS work_item_labels_label ON work_item_labels (label_id, item_id)`,
  `ALTER TABLE work_items ADD COLUMN sponsor_user_id TEXT`,
  `ALTER TABLE work_items ADD COLUMN agent_assignee TEXT`,
  // Shared defaults for new lead threads. `version` protects the project's draft settings from stale saves.
  `CREATE TABLE IF NOT EXISTS project_lead_defaults (
    project_id TEXT PRIMARY KEY, default_kind TEXT NOT NULL DEFAULT 'quick' CHECK (default_kind IN ('quick', 'work')),
    default_thinking TEXT DEFAULT 'medium', instructions TEXT NOT NULL DEFAULT '', version INTEGER NOT NULL DEFAULT 1)`,
  // Thinking stays pending until the created Sand session confirms and accepts `config.thinking`.
  `ALTER TABLE lead_threads ADD COLUMN thinking TEXT`,
  // Project keys (docs/design/project-agents.md §4): a shared project has a key, unique in the tenant; a workspace has
  // none. The keys of existing shared projects come from their names after these statements (backfillProjectKeys).
  `ALTER TABLE projects ADD COLUMN key TEXT`,
  `CREATE UNIQUE INDEX IF NOT EXISTS projects_key ON projects (tenant_id, key) WHERE key IS NOT NULL`,
  // The team agent of a project (project-agents.ts, docs/design/project-agents.md §5): the Agent Plane agent ID that
  // the owner chose. The link is active only while the agent's registry entry names the project key.
  `CREATE TABLE IF NOT EXISTS project_agents (
    project_id TEXT PRIMARY KEY, agent_id TEXT NOT NULL, updated_by TEXT NOT NULL, updated_at TEXT NOT NULL)`,
];

/** A shared project with no key yet: a row from before the keys, or one that an older image made. */
interface KeylessProject {
  id: string;
  tenant_id: string;
  name: string;
}

/**
 * The keys of keyless shared projects, in the order given (created time, then id): the key from the name, else with
 * `-2`, `-3`, ... when the tenant already has it. `taken`: the keys that the tenants have. Names are not changed.
 */
export function backfillProjectKeys(rows: readonly KeylessProject[], taken: readonly { tenant_id: string; key: string }[]): { id: string; key: string }[] {
  const used = new Set(taken.map(({ tenant_id, key }) => `${tenant_id}\n${key}`));
  return rows.map(({ id, tenant_id, name }) => {
    const base = deriveProjectKey(name);
    let key = base;
    for (let n = 2; used.has(`${tenant_id}\n${key}`); n++) key = projectKeyWithSuffix(base, n);
    used.add(`${tenant_id}\n${key}`);
    return { id, key };
  });
}

const KEYLESS_PROJECTS = "SELECT id, tenant_id, name FROM projects WHERE kind = 'project' AND key IS NULL ORDER BY created_at, id";
const PROJECT_KEYS = "SELECT tenant_id, key FROM projects WHERE key IS NOT NULL";
const SET_PROJECT_KEY = "UPDATE projects SET key = ? WHERE id = ? AND key IS NULL";

/** The columns of lead_threads before thread kinds, in their order (the copy of LEAD_THREAD_KINDS). */
const THREAD_COLUMNS = "id, lead_id, project_id, client_thread_id, title, session_id, sandbox_name, work_item_id, state, model, "
  + "initial_prompt, first_prompt_id, next_attempt_at, created_at, last_activity_at, visibility";

/**
 * Thread kinds: the column `lead_threads.kind` (`quick`, `work`; `run` is kept for the threads of automations, not built
 * yet) and a nullable `work_item_id` (a quick thread has no work item). SQLite cannot drop a NOT NULL constraint, so the
 * table is made again, once, in the transaction of the migration: the rows are copied with their rowid, and each
 * existing thread is a `work` thread (it has its work item). It runs when lead_threads has no column `kind` (also on a
 * new store, after the statements above). No row and no work item is deleted. An older image keeps working on the new
 * table: its inserts get the default `work`, with their work item.
 */
const LEAD_THREAD_KINDS = [
  `CREATE TABLE lead_threads_kinds (
    id TEXT PRIMARY KEY, lead_id TEXT NOT NULL, project_id TEXT NOT NULL, client_thread_id TEXT NOT NULL,
    title TEXT NOT NULL, session_id TEXT, sandbox_name TEXT, work_item_id TEXT, state TEXT NOT NULL,
    model TEXT, initial_prompt TEXT NOT NULL, first_prompt_id TEXT, next_attempt_at TEXT,
    created_at TEXT NOT NULL, last_activity_at TEXT NOT NULL,
    visibility TEXT NOT NULL DEFAULT 'private' CHECK (visibility IN ('private', 'project')),
    kind TEXT NOT NULL DEFAULT 'work' CHECK (kind IN ('quick', 'work', 'run')),
    CHECK (kind <> 'work' OR work_item_id IS NOT NULL),
    UNIQUE (lead_id, client_thread_id))`,
  `INSERT INTO lead_threads_kinds (rowid, ${THREAD_COLUMNS}, kind) SELECT rowid, ${THREAD_COLUMNS}, 'work' FROM lead_threads ORDER BY rowid`,
  `DROP TABLE lead_threads`,
  `ALTER TABLE lead_threads_kinds RENAME TO lead_threads`,
  `CREATE INDEX IF NOT EXISTS lead_threads_owner ON lead_threads (lead_id, created_at, id)`,
];

/** SQLite has no ADD COLUMN IF NOT EXISTS: a repeated ALTER TABLE fails, and only that duplicate-column error is ignored. */
function isDuplicateColumn(error: unknown, column: string): boolean {
  if (typeof error !== "object" || error === null) return false;
  const message = (error as { message?: unknown }).message;
  return typeof message === "string" && message.toLowerCase().includes(`duplicate column name: ${column}`);
}

/** The table and column that an ALTER TABLE statement adds, or null. */
const addedColumn = (statement: string): { table: string; column: string } | null => {
  const match = /^ALTER TABLE ([a-z_]+) ADD COLUMN ([a-z_]+)\b/.exec(statement);
  return match ? { table: match[1]!, column: match[2]! } : null;
};


function applySqlite(db: { exec(statement: string): unknown }, statement: string): void {
  try {
    db.exec(statement);
  } catch (error) {
    const column = addedColumn(statement);
    if (!column || !isDuplicateColumn(error, column.column)) throw error;
  }
}

/**
 * All statements in one transaction and one batch: on a remote store (db-libsql.ts) that is a few round trips, not one
 * for each statement. The columns of the altered tables are read in the same transaction, so an earlier start's ALTER
 * TABLE is left out, also when two instances start at the same time.
 */
export async function migrate(db: Db): Promise<void> {
  await db.tx(async (tx) => {
    const present = new Set((await tx.all<{ table_name: string; name: string }>(
      `SELECT 'project_repos' AS table_name, name FROM pragma_table_info('project_repos')
       UNION ALL SELECT 'projects' AS table_name, name FROM pragma_table_info('projects')
       UNION ALL SELECT 'lead_threads' AS table_name, name FROM pragma_table_info('lead_threads')
       UNION ALL SELECT 'work_items' AS table_name, name FROM pragma_table_info('work_items')`, 
    )).map((row) => `${row.table_name}.${row.name}`));
    const migrateThreadKinds = !present.has("lead_threads.kind");
    const thinkingColumn = STATEMENTS.find((statement) => {
      const column = addedColumn(statement);
      return column?.table === "lead_threads" && column.column === "thinking";
    });
    const statements = STATEMENTS.filter((statement) => {
      const column = addedColumn(statement);
      if (migrateThreadKinds && column?.table === "lead_threads" && column.column === "thinking") return false;
      return column === null || !present.has(`${column.table}.${column.column}`);
    });
    if (migrateThreadKinds) {
      statements.push(...LEAD_THREAD_KINDS);
      if (thinkingColumn) statements.push(thinkingColumn);
    }
    await tx.batch(statements.map((sql) => ({ sql })));
    // Project keys: in the same transaction, after the column and its index. A start with no keyless project reads once.
    const keyless = await tx.all<KeylessProject>(KEYLESS_PROJECTS);
    if (keyless.length > 0) {
      const keys = backfillProjectKeys(keyless, await tx.all<{ tenant_id: string; key: string }>(PROJECT_KEYS));
      await tx.batch(keys.map(({ id, key }) => ({ sql: SET_PROJECT_KEY, params: [key, id] })));
    }
  });
}

/** A plain SQLite database (bun:sqlite): `exec`, a read, and a transaction. */
export interface SqliteMigrationDb {
  exec(statement: string): unknown;
  query(sql: string): { all(): unknown[] };
  run(sql: string, params: string[]): unknown;
  transaction(run: () => void): () => void;
}

/** The same statements on a plain SQLite database: the handoff runs it when this copy becomes the writer (main.ts). */
export function migrateSqlite(db: SqliteMigrationDb): void {
  const before = db.query("SELECT name FROM pragma_table_info('lead_threads')").all() as { name: string }[];
  const migrateThreadKinds = !before.some((column) => column.name === "kind");
  const thinkingColumn = STATEMENTS.find((statement) => {
    const column = addedColumn(statement);
    return column?.table === "lead_threads" && column.column === "thinking";
  });
  for (const statement of STATEMENTS) {
    const column = addedColumn(statement);
    if (migrateThreadKinds && column?.table === "lead_threads" && column.column === "thinking") continue;
    applySqlite(db, statement);
  }
  const columns = db.query("SELECT name FROM pragma_table_info('lead_threads')").all() as { name: string }[];
  if (!columns.some((column) => column.name === "kind")) {
    db.transaction(() => {
      for (const statement of LEAD_THREAD_KINDS) db.exec(statement);
      if (thinkingColumn) applySqlite(db, thinkingColumn);
    })();
  }
  // Project keys, as in migrate. The write transaction only when a shared project has no key.
  if (db.query(KEYLESS_PROJECTS).all().length > 0) {
    db.transaction(() => {
      const keyless = db.query(KEYLESS_PROJECTS).all() as KeylessProject[];
      const keys = backfillProjectKeys(keyless, db.query(PROJECT_KEYS).all() as { tenant_id: string; key: string }[]);
      for (const { id, key } of keys) db.run(SET_PROJECT_KEY, [key, id]);
    })();
  }
}
