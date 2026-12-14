-- An Orchestra SQLite store, made by the code of main before the removal of the PostgreSQL store (the schema, then
-- the rows). sqlite-existing.test.ts opens it with this release and checks that nothing changes.
CREATE TABLE users (
    id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, login TEXT NOT NULL, first_seen_at TEXT NOT NULL, last_seen_at TEXT NOT NULL);
CREATE TABLE projects (
    id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, name TEXT NOT NULL, owner_user_id TEXT NOT NULL,
    client_project_id TEXT NOT NULL, state TEXT NOT NULL, version INTEGER NOT NULL,
    created_at TEXT NOT NULL, updated_at TEXT NOT NULL, archived_at TEXT, archive_reason TEXT);
CREATE UNIQUE INDEX projects_client ON projects (tenant_id, owner_user_id, client_project_id);
CREATE INDEX projects_owner ON projects (tenant_id, owner_user_id, state, created_at, id);
CREATE TABLE project_members (
    project_id TEXT NOT NULL, user_id TEXT NOT NULL, role TEXT NOT NULL, added_by TEXT NOT NULL, added_at TEXT NOT NULL,
    updated_at TEXT NOT NULL, PRIMARY KEY (project_id, user_id));
CREATE INDEX project_members_user ON project_members (user_id, project_id);
CREATE TABLE audit (
    id TEXT PRIMARY KEY, at TEXT NOT NULL, actor TEXT NOT NULL, action TEXT NOT NULL, result TEXT NOT NULL,
    project_id TEXT, target TEXT, details TEXT NOT NULL);
CREATE INDEX audit_project ON audit (project_id, at);
CREATE TABLE project_settings (
    project_id TEXT PRIMARY KEY, work_return_limit INTEGER NOT NULL);
CREATE TABLE work_items (
    id TEXT PRIMARY KEY, project_id TEXT NOT NULL, title TEXT NOT NULL, description TEXT NOT NULL,
    state TEXT NOT NULL, priority INTEGER NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
    version INTEGER NOT NULL, claim_holder TEXT, claim_number INTEGER NOT NULL, claim_until TEXT,
    returns INTEGER NOT NULL, parked_reason TEXT, cause TEXT NOT NULL, client_item_id TEXT NOT NULL,
    last_claim_holder TEXT);
CREATE UNIQUE INDEX work_items_client ON work_items (project_id, client_item_id);
CREATE INDEX work_items_project_state ON work_items (project_id, state, created_at, id);
CREATE INDEX work_items_queue ON work_items (project_id, state, priority, created_at, id);
CREATE TABLE work_deps (
    item_id TEXT NOT NULL, depends_on_id TEXT NOT NULL, PRIMARY KEY (item_id, depends_on_id));
CREATE INDEX work_deps_target ON work_deps (depends_on_id, item_id);
CREATE TABLE work_transitions (
    id TEXT PRIMARY KEY, item_id TEXT NOT NULL, "from" TEXT, "to" TEXT NOT NULL,
    cause TEXT NOT NULL, actor TEXT NOT NULL, at TEXT NOT NULL);
CREATE INDEX work_transitions_item ON work_transitions (item_id, at, id);
CREATE TABLE work_timeouts (
    item_id TEXT PRIMARY KEY, reason TEXT NOT NULL, since TEXT NOT NULL);
CREATE INDEX work_timeouts_since ON work_timeouts (since, item_id);
CREATE TABLE dispatch_settings (
    project_id TEXT PRIMARY KEY, pickup TEXT NOT NULL, cap INTEGER NOT NULL, retry_limit INTEGER NOT NULL,
    backoff_start_ms INTEGER NOT NULL, start_limit_ms INTEGER NOT NULL, version INTEGER NOT NULL);
CREATE TABLE work_dispatch_requesters (
    item_id TEXT PRIMARY KEY, user_id TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE TABLE dispatches (
    id TEXT PRIMARY KEY, project_id TEXT NOT NULL, item_id TEXT NOT NULL, state TEXT NOT NULL, result TEXT,
    tries INTEGER NOT NULL, next_at TEXT, session_id TEXT, prompt_id TEXT, claim_number INTEGER,
    requested_by TEXT NOT NULL, start_limit_ms INTEGER NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, version INTEGER NOT NULL);
CREATE UNIQUE INDEX dispatches_open_item ON dispatches (item_id) WHERE state <> 'settled';
CREATE INDEX dispatches_project_state ON dispatches (project_id, state, created_at, id);
CREATE INDEX dispatches_due ON dispatches (state, next_at, updated_at);
CREATE TABLE dispatch_runs (
    dispatch_id TEXT NOT NULL, try_number INTEGER NOT NULL, session_id TEXT NOT NULL,
    started_at TEXT NOT NULL, ended_at TEXT, end_code TEXT, PRIMARY KEY (dispatch_id, try_number));
CREATE INDEX dispatch_runs_open ON dispatch_runs (ended_at, dispatch_id);
CREATE TABLE dispatch_transitions (
    id TEXT PRIMARY KEY, dispatch_id TEXT NOT NULL, "from" TEXT, "to" TEXT NOT NULL,
    cause TEXT NOT NULL, actor TEXT NOT NULL, at TEXT NOT NULL);
CREATE INDEX dispatch_transitions_dispatch ON dispatch_transitions (dispatch_id, at, id);
CREATE TABLE work_submissions (
    item_id TEXT PRIMARY KEY, output_kind TEXT NOT NULL, output_ref TEXT NOT NULL, submitted_at TEXT NOT NULL);
CREATE TABLE dispatch_event_cursor (
    id INTEGER PRIMARY KEY CHECK (id = 1), cursor BIGINT NOT NULL);
CREATE TABLE project_repos (
    project_id TEXT NOT NULL, repo_key TEXT NOT NULL, base_branch TEXT, position INTEGER NOT NULL,
    added_by TEXT NOT NULL, added_at TEXT NOT NULL, default_branch TEXT, verified INTEGER NOT NULL DEFAULT 0, UNIQUE (project_id, repo_key));
CREATE INDEX project_repos_order ON project_repos (project_id, position, added_at, repo_key);
CREATE TABLE work_sessions (
    session_id TEXT PRIMARY KEY, project_id TEXT NOT NULL, item_id TEXT NOT NULL, sandbox_name TEXT NOT NULL,
    linked_at TEXT NOT NULL, linked_by TEXT NOT NULL, role TEXT NOT NULL, status TEXT NOT NULL);
CREATE INDEX work_sessions_item ON work_sessions (item_id, linked_at, session_id);
CREATE INDEX work_sessions_project ON work_sessions (project_id, linked_at, session_id);
CREATE TABLE work_comments (
    id TEXT PRIMARY KEY, project_id TEXT NOT NULL, item_id TEXT NOT NULL, user_id TEXT NOT NULL,
    session_id TEXT NOT NULL, client_id TEXT NOT NULL, text TEXT NOT NULL, created_at TEXT NOT NULL,
    UNIQUE (session_id, client_id));
CREATE INDEX work_comments_item ON work_comments (project_id, item_id, created_at, id);
CREATE TABLE project_memory_entries (
    id TEXT PRIMARY KEY, project_id TEXT NOT NULL, user_id TEXT NOT NULL, session_id TEXT NOT NULL,
    client_id TEXT NOT NULL, text TEXT NOT NULL, created_at TEXT NOT NULL,
    UNIQUE (project_id, session_id, client_id));
CREATE INDEX project_memory_order ON project_memory_entries (project_id, created_at, id);
CREATE TABLE agent_work_links (
    project_id TEXT NOT NULL, item_id TEXT NOT NULL, person_id TEXT NOT NULL, session_id TEXT NOT NULL,
    linked_at TEXT NOT NULL, PRIMARY KEY (session_id, item_id));
CREATE INDEX agent_work_links_item ON agent_work_links (project_id, item_id, session_id);
CREATE TABLE leads (
    id TEXT PRIMARY KEY, project_id TEXT NOT NULL, owner_kind TEXT NOT NULL, owner_user_id TEXT NOT NULL,
    model TEXT, auto_start INTEGER NOT NULL, max_live_per_thread INTEGER NOT NULL, max_live INTEGER NOT NULL,
    daily_limit INTEGER NOT NULL, version INTEGER NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
    UNIQUE (project_id, owner_kind, owner_user_id));
CREATE INDEX leads_project_owner ON leads (project_id, owner_user_id);
CREATE TABLE lead_threads (
    id TEXT PRIMARY KEY, lead_id TEXT NOT NULL, project_id TEXT NOT NULL, client_thread_id TEXT NOT NULL,
    title TEXT NOT NULL, session_id TEXT, sandbox_name TEXT, work_item_id TEXT NOT NULL, state TEXT NOT NULL,
    model TEXT, initial_prompt TEXT NOT NULL, first_prompt_id TEXT, next_attempt_at TEXT,
    created_at TEXT NOT NULL, last_activity_at TEXT NOT NULL,
    UNIQUE (lead_id, client_thread_id));
CREATE INDEX lead_threads_owner ON lead_threads (lead_id, created_at, id);
CREATE TABLE lead_delegations (
    id TEXT PRIMARY KEY, thread_id TEXT NOT NULL, title TEXT NOT NULL, work_item_id TEXT NOT NULL,
    prompt TEXT NOT NULL, model TEXT, report_mode TEXT NOT NULL, state TEXT NOT NULL, child_session_id TEXT,
    child_prompt_id TEXT, result_state TEXT, result_summary TEXT, rollup_state TEXT, rollup_due_at TEXT,
    next_attempt_at TEXT, created_at TEXT NOT NULL, started_at TEXT, ended_at TEXT);
CREATE INDEX lead_delegations_thread_state ON lead_delegations (thread_id, state, created_at, id);
CREATE INDEX lead_delegations_project_day ON lead_delegations (created_at, state);
CREATE TABLE lead_event_receipts (
    event_cursor BIGINT PRIMARY KEY, session_id TEXT NOT NULL, event_type TEXT NOT NULL, handled_at TEXT NOT NULL);
CREATE TABLE lead_rollup_batches (
    id TEXT PRIMARY KEY, thread_id TEXT NOT NULL, client_request_id TEXT NOT NULL, state TEXT NOT NULL,
    created_at TEXT NOT NULL, sent_at TEXT, UNIQUE (thread_id, client_request_id));
CREATE TABLE agent_capabilities (
    id TEXT PRIMARY KEY, kind TEXT NOT NULL, ref_id TEXT NOT NULL, project_id TEXT NOT NULL, person_id TEXT NOT NULL,
    thread_id TEXT, item_id TEXT, attempt TEXT NOT NULL, sand_session_id TEXT, tools TEXT NOT NULL,
    expires_at TEXT NOT NULL, revoked_at TEXT, revoke_reason TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE INDEX agent_capabilities_ref ON agent_capabilities (kind, ref_id, created_at, id);
CREATE INDEX agent_capabilities_session ON agent_capabilities (sand_session_id);
CREATE INDEX agent_capabilities_project ON agent_capabilities (project_id, revoked_at);
CREATE INDEX agent_capabilities_thread ON agent_capabilities (thread_id);
CREATE TABLE agent_tool_receipts (
    capability_id TEXT NOT NULL, client_id TEXT NOT NULL, tool TEXT NOT NULL, payload_hash TEXT NOT NULL,
    status TEXT NOT NULL, result TEXT, created_at TEXT NOT NULL, completed_at TEXT,
    PRIMARY KEY (capability_id, client_id));
CREATE TABLE migrations (
    id TEXT PRIMARY KEY, applied_at TEXT NOT NULL, details TEXT NOT NULL);
CREATE TABLE wake_state (
    product TEXT PRIMARY KEY, last_ping_at TEXT NOT NULL, last_ok_at TEXT);
CREATE TABLE sand_requests (
    session_id TEXT NOT NULL, request_id TEXT NOT NULL, kind TEXT NOT NULL, ref_kind TEXT NOT NULL, ref_id TEXT NOT NULL,
    opened_at TEXT NOT NULL, escalated_at TEXT, parked_at TEXT, PRIMARY KEY (session_id, request_id));
CREATE INDEX sand_requests_ref ON sand_requests (ref_kind, ref_id, opened_at);
CREATE TABLE session_branches (
    session_id TEXT PRIMARY KEY, item_id TEXT NOT NULL, branch_prefix TEXT NOT NULL, repositories TEXT NOT NULL,
    created_at TEXT NOT NULL);
CREATE TABLE session_pull_requests (
    session_id TEXT NOT NULL, repository TEXT NOT NULL, number INTEGER NOT NULL, host TEXT NOT NULL, url TEXT NOT NULL,
    head TEXT, base TEXT, draft INTEGER, ref_kind TEXT, ref_id TEXT, opened_at TEXT NOT NULL, updated_at TEXT NOT NULL,
    PRIMARY KEY (session_id, repository, number));
INSERT INTO "users" ("id", "tenant_id", "login", "first_seen_at", "last_seen_at") VALUES ('alice', 't1', 'alice@example.com', '2026-12-01T10:00:01.000Z', '2026-12-01T10:00:01.000Z');
INSERT INTO "projects" ("id", "tenant_id", "name", "owner_user_id", "client_project_id", "state", "version", "created_at", "updated_at", "archived_at", "archive_reason") VALUES ('prj_c82c601796464a2797c9', 't1', 'Shop', 'alice', 'c1', 'active', 1, '2026-12-01T10:00:02.000Z', '2026-12-01T10:00:02.000Z', NULL, NULL);
INSERT INTO "project_members" ("project_id", "user_id", "role", "added_by", "added_at", "updated_at") VALUES ('prj_c82c601796464a2797c9', 'alice', 'owner', 'alice', '2026-12-01T10:00:02.000Z', '2026-12-01T10:00:02.000Z');
INSERT INTO "project_members" ("project_id", "user_id", "role", "added_by", "added_at", "updated_at") VALUES ('prj_c82c601796464a2797c9', 'bob', 'member', 'alice', '2026-12-01T10:00:04.000Z', '2026-12-01T10:00:04.000Z');
INSERT INTO "audit" ("id", "at", "actor", "action", "result", "project_id", "target", "details") VALUES ('192ff978-687d-4cd2-ae51-95889ee4b2c6', '2026-12-01T10:00:03.000Z', 'alice', 'project.created', 'ok', 'prj_c82c601796464a2797c9', NULL, '{}');
INSERT INTO "audit" ("id", "at", "actor", "action", "result", "project_id", "target", "details") VALUES ('55781a36-1c29-4b59-9d7f-36c7c8f3c7c0', '2026-12-01T10:00:05.000Z', 'alice', 'project_member.role_set', 'ok', 'prj_c82c601796464a2797c9', 'bob', '{"role":"member"}');
INSERT INTO "audit" ("id", "at", "actor", "action", "result", "project_id", "target", "details") VALUES ('aa4f9a01-b9e1-4c61-8390-9bb5a195c18d', '2026-12-01T10:00:07.000Z', 'alice', 'repo.bound', 'ok', 'prj_c82c601796464a2797c9', 'octo/shop', '{}');
INSERT INTO "audit" ("id", "at", "actor", "action", "result", "project_id", "target", "details") VALUES ('87d265b9-7f99-4f6a-a096-40c7afd9cb6d', '2026-12-01T10:00:09.000Z', 'alice', 'repo.bound', 'ok', 'prj_c82c601796464a2797c9', 'octo/docs', '{"baseBranch":"dev"}');
INSERT INTO "project_settings" ("project_id", "work_return_limit") VALUES ('prj_c82c601796464a2797c9', 3);
INSERT INTO "dispatch_event_cursor" ("id", "cursor") VALUES (1, 9007199254740991);
INSERT INTO "project_repos" ("project_id", "repo_key", "base_branch", "position", "added_by", "added_at", "default_branch", "verified") VALUES ('prj_c82c601796464a2797c9', 'octo/shop', NULL, 0, 'alice', '2026-12-01T10:00:06.000Z', 'main', 1);
INSERT INTO "project_repos" ("project_id", "repo_key", "base_branch", "position", "added_by", "added_at", "default_branch", "verified") VALUES ('prj_c82c601796464a2797c9', 'octo/docs', 'dev', 1, 'alice', '2026-12-01T10:00:08.000Z', NULL, 0);
INSERT INTO "session_pull_requests" ("session_id", "repository", "number", "host", "url", "head", "base", "draft", "ref_kind", "ref_id", "opened_at", "updated_at") VALUES ('s1', 'octo/shop', 7, 'github.com', 'https://github.com/octo/shop/pull/7', 'orchestra/w1/a', 'main', 1, 'dispatch', 'd1', '2026-12-01T11:00:00.000Z', '2026-12-01T11:00:02.000Z');
INSERT INTO "session_pull_requests" ("session_id", "repository", "number", "host", "url", "head", "base", "draft", "ref_kind", "ref_id", "opened_at", "updated_at") VALUES ('s1', 'octo/shop', 8, 'github.com', 'https://github.com/octo/shop/pull/8', NULL, NULL, NULL, 'dispatch', 'd1', '2026-12-01T11:00:01.000Z', '2026-12-01T11:00:02.000Z');
