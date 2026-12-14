import {
  type Dispatch,
  type DispatchDetail,
  type DispatchRun,
  type DispatchSettings,
  type DispatchSettingsBody,
  type NeedsYouCard,
  type WorkItem,
} from "@orchestra/orchestra-contract";
import { allows } from "@orchestra/orchestra-contract";
import type { Db, Tx } from "./db.ts";
import { OrchestraError, type Caller, type OrchestraStore } from "./store.ts";
import { WorkStore } from "./work.ts";
import { type SandApi, type SandPromptState, type SandSessionPolicy, type SandSessionState, type ServiceEvent, SandApiError, sessionLimitCode, workerPolicy, workerPrompt } from "./sand.ts";
import { bindCapabilitySession, issueCapability, revokeForSandEvent, revokeRef, WORKER_TIMEOUT_SECONDS } from "./capabilities.ts";
import { applyRequestEvent, clearRequestsForEvent, isRequestEvent, openRequests } from "./sand-requests.ts";
import { applyPullRequestEvent, isPullRequestEvent, pullRequestsBySession, pullRequestsOf, savePullRequests } from "./sand-pull-requests.ts";

type DispatchRow = {
  id: string;
  project_id: string;
  item_id: string;
  state: Dispatch["state"];
  result: string | null;
  tries: number;
  next_at: string | null;
  session_id: string | null;
  prompt_id: string | null;
  claim_number: number | null;
  requested_by: string;
  start_limit_ms: number;
  created_at: string;
  updated_at: string;
  version: number;
};

type ItemRow = {
  id: string;
  project_id: string;
  title: string;
  description: string;
  state: string;
  version: number;
  claim_holder: string | null;
  claim_number: number;
};

type SettingsRow = {
  pickup: "auto" | "manual";
  cap: number;
  retry_limit: number;
  backoff_start_ms: number;
  start_limit_ms: number;
  version: number;
};

type RunRow = {
  dispatch_id: string;
  try_number: number;
  session_id: string;
  started_at: string;
  ended_at: string | null;
  end_code: string | null;
};

type Change = {
  state: Dispatch["state"];
  cause: string;
  result?: string | null;
  nextAt?: string | null;
  sessionId?: string | null;
  promptId?: string | null;
  claimNumber?: number | null;
  requestedBy?: string;
  startLimitMs?: number;
};

const DEFAULT_SETTINGS: DispatchSettings = {
  pickup: "manual",
  cap: 2,
  retryLimit: 1,
  backoffStartMs: 2 * 60_000,
  startLimitMs: 2 * 60_000,
  version: 0,
};
const DISPATCH_ACTOR = "system:orchestra-dispatch";
const RETRYABLE_FAILURES: Record<string, true> = {
  session_timeout: true, turn_timeout: true, finish_timeout: true, sandbox_lost: true, boot_timeout: true, start_timeout: true,
};
const KNOWN_FAILURES: Record<string, true> = {
  ...RETRYABLE_FAILURES, harness_error: true, bad_env: true, protocol_mismatch: true, cancelled: true,
};
const ITEM_SELECT = `SELECT w.id, w.project_id, w.title, w.description, w.state, w.version, w.claim_holder, w.claim_number
  FROM work_items w`;
const EVENT_WAIT_SECONDS = 5;
const EVENT_CURSOR_ID = 1;
const EVENT_FALLBACK_MS = 5 * 60_000;
const EVENT_RETRY_START_MS = 1_000;
const EVENT_RETRY_MAX_MS = 30_000;

function sleepFor(milliseconds: number): Promise<void> {
  const { promise, resolve } = Promise.withResolvers<void>();
  setTimeout(resolve, milliseconds);
  return promise;
}

function settingsView(row: SettingsRow | null): DispatchSettings {
  return row ? {
    pickup: row.pickup === "auto" ? "manual" : row.pickup,
    cap: Number(row.cap),
    retryLimit: Number(row.retry_limit),
    backoffStartMs: Number(row.backoff_start_ms),
    startLimitMs: Number(row.start_limit_ms),
    version: Number(row.version),
  } : DEFAULT_SETTINGS;
}

function dispatchView(row: DispatchRow, title: string): Dispatch {
  return {
    id: row.id,
    projectId: row.project_id,
    itemId: row.item_id,
    title,
    state: row.state,
    result: row.result,
    tries: Number(row.tries),
    nextAt: row.next_at,
    sessionId: row.session_id,
    promptId: row.prompt_id,
    requestedBy: row.requested_by,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    version: Number(row.version),
  };
}

function runView(row: RunRow): DispatchRun {
  return {
    try: Number(row.try_number),
    sessionId: row.session_id,
    startedAt: row.started_at,
    endedAt: row.ended_at,
    endCode: row.end_code,
  };
}

function failureCode(error: string | null): string {
  if (!error) return "unknown";
  for (const code of Object.keys(KNOWN_FAILURES)) {
    if (new RegExp(`(^|[^a-z0-9_])${code}($|[^a-z0-9_])`, "i").test(error)) return code;
  }
  const token = /^([a-z][a-z0-9_]{0,63})$/i.exec(error.trim())?.[1]?.toLowerCase();
  return token && Object.hasOwn(KNOWN_FAILURES, token) ? token : "unknown";
}

export interface DispatchOptions {
  backend: string;
  harness: string;
  now?: () => Date;
}
export interface LeadEventConsumer {
  consume(event: ServiceEvent): Promise<boolean>;
  recover(latestCursor: number): Promise<boolean>;
}

/** Dispatch state, transitions, runs, settings and needs-you cards. Sand I/O always happens outside DB transactions. */
export class DispatchStore {
  private readonly now: () => Date;
  private readonly driving = new Set<string>();
  private ticking = false;
  private readonly fallbackPollAt = new Map<string, number>();
  private readonly immediatePollPending = new Set<string>();
  private eventConsumer: Promise<void> | null = null;
  private stopEventConsumerRequested = false;

  constructor(
    readonly store: OrchestraStore,
    readonly work: WorkStore,
    private readonly sand: SandApi | null,
    private readonly options: DispatchOptions,
    private readonly leadEvents?: LeadEventConsumer,
  ) {
    this.now = options.now ?? (() => new Date());
  }

  get enabled(): boolean {
    return this.sand !== null;
  }

  private time(): string {
    return this.now().toISOString();
  }

  private get db(): Db {
    return this.store.db;
  }

  private async projectAccess(tx: Tx, caller: Caller, projectId: string, level: "read" | "write" | "admin"): Promise<{ state: string; role: string }> {
    const project = await tx.get<{ state: string; role: string }>(
      `SELECT p.state, m.role FROM projects p JOIN project_members m ON m.project_id = p.id
       WHERE p.id = ? AND p.tenant_id = ? AND m.user_id = ?`, projectId, caller.tenant, caller.id,
    );
    if (!project) throw new OrchestraError("not_found", "no such project");
    if (!allows(project.role as "owner" | "member" | "viewer", level)) {
      throw new OrchestraError("forbidden", level === "admin" ? "only a project owner may change dispatch settings" : "only a project member may dispatch work");
    }
    if (level !== "read" && project.state !== "active") throw new OrchestraError("invalid_state", "the project is archived");
    return project;
  }

  private async audit(tx: Tx, actor: string, action: string, projectId: string, target: string | null, details: Record<string, string> = {}): Promise<void> {
    await tx.run(
      `INSERT INTO audit (id, at, actor, action, result, project_id, target, details)
       VALUES (?, ?, ?, ?, 'ok', ?, ?, ?)`,
      crypto.randomUUID(), this.time(), actor, action, projectId, target, JSON.stringify(details),
    );
  }

  private async getRow(tx: Tx, dispatchId: string): Promise<DispatchRow> {
    const row = await tx.get<DispatchRow>("SELECT * FROM dispatches WHERE id = ?", dispatchId);
    if (!row) throw new OrchestraError("not_found", "no such dispatch");
    return row;
  }

  private async move(tx: Tx, row: DispatchRow, change: Change, actor: string): Promise<DispatchRow> {
    const at = this.time();
    const value = <K extends keyof Change, T>(key: K, current: T): T => Object.hasOwn(change, key) ? change[key] as T : current;
    const updated = await tx.get<{ version: number }>(
      `UPDATE dispatches SET state = ?, result = ?, next_at = ?, session_id = ?, prompt_id = ?, claim_number = ?,
       requested_by = ?, start_limit_ms = ?, updated_at = ?, version = version + 1 WHERE id = ? AND version = ? RETURNING version`,
      change.state, value("result", row.result), value("nextAt", row.next_at), value("sessionId", row.session_id),
      value("promptId", row.prompt_id), value("claimNumber", row.claim_number), value("requestedBy", row.requested_by),
      value("startLimitMs", Number(row.start_limit_ms)), at, row.id, row.version,
    );
    if (!updated) throw new OrchestraError("version_conflict", "the dispatch changed");
    // A dispatch try that is no longer requested or active ends the agent tool capability of its session.
    if (change.state !== "requested" && change.state !== "active") await revokeRef(tx, "dispatch", row.id, `dispatch_${change.state}`, at);
    await tx.run(
      `INSERT INTO dispatch_transitions (id, dispatch_id, "from", "to", cause, actor, at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      crypto.randomUUID(), row.id, row.state, change.state, change.cause, actor, at,
    );
    await this.audit(tx, actor, "dispatch.moved", row.project_id, row.id, {
      from: row.state,
      to: change.state,
      cause: change.cause,
      ...(change.result ? { result: change.result } : {}),
    });
    return (await tx.get<DispatchRow>("SELECT * FROM dispatches WHERE id = ?", row.id))!;
  }

  private async finishRunIn(tx: Tx, dispatchId: string, tryNumber: number, endCode: string): Promise<void> {
    await tx.run(
      "UPDATE dispatch_runs SET ended_at = COALESCE(ended_at, ?), end_code = ? WHERE dispatch_id = ? AND try_number = ?",
      this.time(), endCode, dispatchId, tryNumber,
    );
  }

  private async finishRun(dispatchId: string, tryNumber: number, endCode: string): Promise<void> {
    await this.db.tx((tx) => this.finishRunIn(tx, dispatchId, tryNumber, endCode));
  }

  private async settleClaimLost(row: DispatchRow): Promise<void> {
    await this.db.tx(async (tx) => {
      const current = await this.getRow(tx, row.id);
      if (current.state !== "active") return;
      await tx.run("UPDATE dispatch_runs SET end_code = 'stop_requested' WHERE dispatch_id = ? AND try_number = ? AND ended_at IS NULL", row.id, row.tries);
      await this.move(tx, current, { state: "held", cause: "claim_lost", result: "claim_lost", nextAt: null, claimNumber: null }, DISPATCH_ACTOR);
    });
    await this.processPendingStops();
  }

  private async releaseAndMoveActive(row: DispatchRow, change: Change, endCode: string): Promise<void> {
    try {
      await this.work.releaseForDispatch(row.item_id, row.session_id!, Number(row.claim_number), async (tx) => {
        const current = await this.getRow(tx, row.id);
        if (current.state !== "active") return;
        await this.finishRunIn(tx, row.id, Number(row.tries), endCode);
        await this.move(tx, current, change, DISPATCH_ACTOR);
      });
    } catch (error) {
      if (!(error instanceof OrchestraError && error.code === "claim_lost")) throw error;
      await this.settleClaimLost(row);
    }
  }

  private async submitAndSettleActive(row: DispatchRow): Promise<void> {
    try {
      await this.work.submitForDispatch(row.item_id, row.session_id!, Number(row.claim_number), async (tx) => {
        const current = await this.getRow(tx, row.id);
        if (current.state !== "active") return;
        await this.finishRunIn(tx, row.id, Number(row.tries), "submitted");
        await this.move(tx, current, { state: "settled", cause: "submitted", result: "submitted", nextAt: null, claimNumber: null }, DISPATCH_ACTOR);
      });
    } catch (error) {
      if (!(error instanceof OrchestraError && error.code === "claim_lost")) throw error;
      await this.settleClaimLost(row);
    }
  }

  private async saveSession(
    dispatchId: string, expectedVersion: number, tryNumber: number, sessionId: string, promptId: string, policy: SandSessionPolicy,
  ): Promise<boolean> {
    return this.db.tx(async (tx) => {
      const row = await this.getRow(tx, dispatchId);
      if (row.state !== "requested" || Number(row.version) !== expectedVersion) {
        if (row.state === "settled" && row.result === "cancelled" && Number(row.tries) < tryNumber) {
          const at = this.time();
          await tx.run(
            `INSERT INTO dispatch_runs (dispatch_id, try_number, session_id, started_at, ended_at, end_code)
             VALUES (?, ?, ?, ?, NULL, 'stop_requested') ON CONFLICT (dispatch_id, try_number) DO NOTHING`,
            dispatchId, tryNumber, sessionId, at,
          );
          await tx.run(
            "UPDATE dispatches SET tries = ?, session_id = ?, prompt_id = ?, updated_at = ?, version = version + 1 WHERE id = ?",
            tryNumber, sessionId, promptId, at, dispatchId,
          );
          await this.audit(tx, row.requested_by, "dispatch.session_started", row.project_id, row.id, { sessionId, try: String(tryNumber) });
        }
        return false;
      }
      const at = this.time();
      await tx.run(
        `INSERT INTO dispatch_runs (dispatch_id, try_number, session_id, started_at, ended_at, end_code)
         VALUES (?, ?, ?, ?, NULL, NULL) ON CONFLICT (dispatch_id, try_number) DO NOTHING`,
        dispatchId, tryNumber, sessionId, at,
      );
      await tx.run(
        `UPDATE dispatches SET tries = ?, session_id = ?, prompt_id = ?, updated_at = ?, version = version + 1
         WHERE id = ? AND version = ?`,
        tryNumber, sessionId, promptId, at, dispatchId, expectedVersion,
      );
      if (policy.git === "push-branch" && policy.branchPrefix) {
        // The branch rule of the session, for the submission (Sand does not report the branch or the pull request).
        await tx.run(
          `INSERT INTO session_branches (session_id, item_id, branch_prefix, repositories, created_at) VALUES (?, ?, ?, ?, ?)
           ON CONFLICT (session_id) DO NOTHING`,
          sessionId, row.item_id, policy.branchPrefix, JSON.stringify(policy.repositories), at,
        );
      }
      await this.audit(tx, row.requested_by, "dispatch.session_started", row.project_id, row.id, { sessionId, try: String(tryNumber) });
      return true;
    });
  }

  private async startRecord(caller: Caller, projectId: string, itemId: string): Promise<string> {
    return this.db.tx(async (tx) => {
      await this.projectAccess(tx, caller, projectId, "write");
      const item = await tx.get<ItemRow>(`${ITEM_SELECT} WHERE w.id = ? AND w.project_id = ?`, itemId, projectId);
      if (!item) throw new OrchestraError("not_found", "no such work item");
      const existing = await tx.get<{ id: string }>("SELECT id FROM dispatches WHERE item_id = ? AND state <> 'settled'", itemId);
      if (existing) throw new OrchestraError("conflict", "the work item already has an open dispatch");
      if (item.state !== "ready") throw new OrchestraError("invalid_transition", "only a ready work item can be dispatched");
      const dep = await tx.get<{ present: number }>(
        `SELECT 1 AS present FROM work_deps d JOIN work_items dep ON dep.id = d.depends_on_id
         WHERE d.item_id = ? AND dep.state <> 'done' LIMIT 1`, itemId,
      );
      if (dep) throw new OrchestraError("dependency_open", "the item has an open dependency");
      const settings = settingsView(await tx.get<SettingsRow>("SELECT * FROM dispatch_settings WHERE project_id = ?", projectId));
      const count = await tx.get<{ n: number }>("SELECT COUNT(*) AS n FROM dispatches WHERE project_id = ? AND state IN ('requested', 'active')", projectId);
      if (Number(count?.n ?? 0) >= settings.cap) throw new OrchestraError("limit_reached", "the project dispatch cap is full");
      const id = `dsp_${crypto.randomUUID()}`;
      const at = this.time();
      await tx.run(
        `INSERT INTO dispatches (id, project_id, item_id, state, result, tries, next_at, session_id, prompt_id, claim_number,
         requested_by, start_limit_ms, created_at, updated_at, version)
         VALUES (?, ?, ?, 'requested', NULL, 0, NULL, NULL, NULL, NULL, ?, ?, ?, ?, 1)`,
        id, projectId, itemId, caller.id, settings.startLimitMs, at, at,
      );
      await tx.run(
        `INSERT INTO dispatch_transitions (id, dispatch_id, "from", "to", cause, actor, at) VALUES (?, ?, NULL, 'requested', 'manual', ?, ?)`,
        crypto.randomUUID(), id, caller.id, at,
      );
      await this.audit(tx, caller.id, "dispatch.created", projectId, id, { itemId, cause: "manual" });
      return id;
    });
  }


  async start(caller: Caller, projectId: string, itemId: string): Promise<DispatchDetail> {
    if (!this.sand) throw new OrchestraError("unavailable", "Sand dispatch is not configured");
    const id = await this.startRecord(caller, projectId, itemId);
    await this.driveRequested(id);
    return this.getById(caller, projectId, id);
  }

  async resume(caller: Caller, projectId: string, itemId: string): Promise<DispatchDetail> {
    if (!this.sand) throw new OrchestraError("unavailable", "Sand dispatch is not configured");
    const id = await this.db.tx(async (tx) => {
      await this.projectAccess(tx, caller, projectId, "write");
      const row = await tx.get<DispatchRow>("SELECT * FROM dispatches WHERE project_id = ? AND item_id = ?", projectId, itemId);
      if (!row) throw new OrchestraError("not_found", "no dispatch for this work item");
      if (row.state !== "held") throw new OrchestraError("invalid_transition", "only a held dispatch can be resumed");
      const settings = settingsView(await tx.get<SettingsRow>("SELECT * FROM dispatch_settings WHERE project_id = ?", projectId));
      const count = await tx.get<{ n: number }>("SELECT COUNT(*) AS n FROM dispatches WHERE project_id = ? AND state IN ('requested', 'active')", projectId);
      if (Number(count?.n ?? 0) >= settings.cap) throw new OrchestraError("limit_reached", "the project dispatch cap is full");
      const item = await tx.get<{ state: string }>("SELECT state FROM work_items WHERE id = ? AND project_id = ?", itemId, projectId);
      if (item?.state !== "ready") throw new OrchestraError("invalid_transition", "the held item's state is not ready");
      const changed = await this.move(tx, row, {
        state: "requested", cause: "resumed", result: null, nextAt: null, sessionId: null, promptId: null,
        claimNumber: null, requestedBy: caller.id, startLimitMs: settings.startLimitMs,
      }, caller.id);
      return changed.id;
    });
    await this.driveRequested(id);
    return this.getById(caller, projectId, id);
  }

  async cancel(caller: Caller, projectId: string, itemId: string): Promise<DispatchDetail> {
    const before = await this.db.tx(async (tx) => {
      await this.projectAccess(tx, caller, projectId, "write");
      const row = await tx.get<DispatchRow>("SELECT * FROM dispatches WHERE project_id = ? AND item_id = ?", projectId, itemId);
      if (!row) throw new OrchestraError("not_found", "no dispatch for this work item");
      return row;
    });
    if (before.state === "settled") return this.getById(caller, projectId, before.id);
    const settle = async (tx: Tx) => {
      const current = await this.getRow(tx, before.id);
      if (current.state === "settled") return;
      await this.move(tx, current, { state: "settled", cause: "person_cancelled", result: "cancelled", nextAt: null, claimNumber: null }, caller.id);
      await tx.run("UPDATE dispatch_runs SET end_code = 'stop_requested' WHERE dispatch_id = ? AND ended_at IS NULL", before.id);
    };
    if (before.session_id && before.claim_number !== null) {
      try {
        await this.work.releaseForDispatch(before.item_id, before.session_id, Number(before.claim_number), settle);
      } catch (error) {
        if (!(error instanceof OrchestraError && error.code === "claim_lost")) throw error;
        await this.db.tx(settle);
      }
    } else if (before.session_id && (before.state === "requested" || before.state === "active")) {
      try {
        const claim = await this.work.claimForDispatch(before.item_id, before.session_id);
        await this.work.releaseForDispatch(before.item_id, before.session_id, claim.claimNumber, settle);
      } catch (error) {
        if (!(error instanceof OrchestraError)) throw error;
        await this.db.tx(settle);
      }
    } else {
      await this.db.tx(settle);
    }
    const row = await this.db.get<DispatchRow>("SELECT * FROM dispatches WHERE id = ?", before.id);
    if (row?.session_id && this.sand && (before.state === "active" || before.state === "requested")) await this.tryStop(row);
    return this.getById(caller, projectId, before.id);
  }

  async submitHeldForReview(caller: Caller, projectId: string, itemId: string, expectedVersion: number): Promise<WorkItem> {
    return this.work.submitHeldDispatch(caller, projectId, itemId, expectedVersion, async (tx, dispatchId, sessionId) => {
      const current = await this.getRow(tx, dispatchId);
      if (current.state !== "held" || current.session_id !== sessionId) {
        throw new OrchestraError("invalid_transition", "the held dispatch changed before submission");
      }
      await this.move(tx, current, {
        state: "settled", cause: "submitted", result: "submitted", nextAt: null, claimNumber: null,
      }, caller.id);
    });
  }

  async getForItem(caller: Caller, projectId: string, itemId: string): Promise<DispatchDetail | null> {
    return this.db.tx(async (tx) => {
      await this.projectAccess(tx, caller, projectId, "read");
      const item = await tx.get<{ id: string }>("SELECT id FROM work_items WHERE id = ? AND project_id = ?", itemId, projectId);
      if (!item) throw new OrchestraError("not_found", "no such work item");
      const row = await tx.get<DispatchRow>("SELECT * FROM dispatches WHERE project_id = ? AND item_id = ? ORDER BY created_at DESC, id DESC LIMIT 1", projectId, itemId);
      return row ? this.detail(tx, row) : null;
    });
  }

  async list(caller: Caller, projectId: string, state?: Dispatch["state"]): Promise<Dispatch[]> {
    return this.db.tx(async (tx) => {
      await this.projectAccess(tx, caller, projectId, "read");
      const rows = state
        ? await tx.all<DispatchRow & { title: string }>(
          `SELECT d.*, w.title FROM dispatches d JOIN work_items w ON w.id = d.item_id
           WHERE d.project_id = ? AND d.state = ? ORDER BY d.created_at, d.id`, projectId, state,
        )
        : await tx.all<DispatchRow & { title: string }>(
          `SELECT d.*, w.title FROM dispatches d JOIN work_items w ON w.id = d.item_id
           WHERE d.project_id = ? ORDER BY d.created_at, d.id`, projectId,
        );
      return rows.map((row) => dispatchView(row, row.title));
    });
  }

  private async getById(caller: Caller, projectId: string, dispatchId: string): Promise<DispatchDetail> {
    return this.db.tx(async (tx) => {
      await this.projectAccess(tx, caller, projectId, "read");
      const row = await tx.get<DispatchRow>("SELECT * FROM dispatches WHERE id = ? AND project_id = ?", dispatchId, projectId);
      if (!row) throw new OrchestraError("not_found", "no such dispatch");
      return this.detail(tx, row);
    });
  }

  private async detail(tx: Tx, row: DispatchRow): Promise<DispatchDetail> {
    const item = await tx.get<{ title: string }>("SELECT title FROM work_items WHERE id = ?", row.item_id);
    const runs = await tx.all<RunRow>("SELECT * FROM dispatch_runs WHERE dispatch_id = ? ORDER BY try_number", row.id);
    const requests = row.state === "active" ? await openRequests(tx, "dispatch", row.id, row.session_id) : [];
    const pullRequests = await pullRequestsOf(tx, runs.map((run) => run.session_id));
    return { ...dispatchView(row, item?.title ?? ""), runs: runs.map(runView), openRequests: requests, pullRequests };
  }

  async getSettings(caller: Caller, projectId: string): Promise<DispatchSettings> {
    return this.db.tx(async (tx) => {
      await this.projectAccess(tx, caller, projectId, "read");
      return settingsView(await tx.get<SettingsRow>("SELECT * FROM dispatch_settings WHERE project_id = ?", projectId));
    });
  }

  async setSettings(caller: Caller, projectId: string, input: DispatchSettingsBody): Promise<DispatchSettings> {
    return this.db.tx(async (tx) => {
      await this.projectAccess(tx, caller, projectId, "admin");
      if (input.pickup === "auto") throw new OrchestraError("invalid_input", "automatic pickup is no longer supported; use manual");
      const current = await tx.get<SettingsRow>("SELECT * FROM dispatch_settings WHERE project_id = ?", projectId);
      const version = Number(current?.version ?? 0);
      if (input.expectedVersion !== version) throw new OrchestraError("version_conflict", "dispatch settings changed; reload them");
      const next = version + 1;
      await tx.run(
        `INSERT INTO dispatch_settings (project_id, pickup, cap, retry_limit, backoff_start_ms, start_limit_ms, version)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (project_id) DO UPDATE SET pickup = excluded.pickup, cap = excluded.cap,
           retry_limit = excluded.retry_limit, backoff_start_ms = excluded.backoff_start_ms,
           start_limit_ms = excluded.start_limit_ms, version = excluded.version`,
        projectId, input.pickup, input.cap, input.retryLimit, input.backoffStartMs, input.startLimitMs, next,
      );
      await this.audit(tx, caller.id, "project.dispatch_settings.updated", projectId, null, {
        pickup: input.pickup, cap: String(input.cap), retryLimit: String(input.retryLimit),
        backoffStartMs: String(input.backoffStartMs), startLimitMs: String(input.startLimitMs),
      });
      return { pickup: input.pickup, cap: input.cap, retryLimit: input.retryLimit, backoffStartMs: input.backoffStartMs, startLimitMs: input.startLimitMs, version: next };
    });
  }

  async needsYou(caller: Caller): Promise<NeedsYouCard[]> {
    return this.db.tx(async (tx) => {
      const held = await tx.all<{
        project_id: string; item_id: string; title: string; id: string; result: string | null; updated_at: string;
        version: number; work_state: string; role: string; session_id: string | null;
      }>(
        `SELECT d.project_id, d.item_id, w.title, d.id, d.result, d.updated_at, w.version, w.state AS work_state,
                m.role, d.session_id
         FROM dispatches d JOIN work_items w ON w.id = d.item_id
         JOIN project_members m ON m.project_id = d.project_id JOIN projects p ON p.id = d.project_id
         WHERE p.tenant_id = ? AND m.user_id = ? AND d.state = 'held'
         ORDER BY d.updated_at, d.project_id, d.item_id`, caller.tenant, caller.id,
      );
      const bySession = await pullRequestsBySession(tx, held.flatMap((row) => row.session_id ? [row.session_id] : []));
      const cards: NeedsYouCard[] = held.map((row): NeedsYouCard => {
        if (row.result === "no_grant") {
          return { kind: "sand_grant", projectId: row.project_id, itemId: row.item_id, title: row.title, dispatchId: row.id, since: row.updated_at };
        }
        const pullRequests = row.session_id ? bySession.get(row.session_id) ?? [] : [];
        return {
          kind: "dispatch_held", projectId: row.project_id, itemId: row.item_id, title: row.title, dispatchId: row.id,
          reason: row.result ?? "unknown", since: row.updated_at, version: Number(row.version), pullRequests,
          canSubmitForReview: row.role !== "viewer" && row.work_state === "ready" && pullRequests.length > 0,
        };
      });
      // The agent waits for an answer: only the person who started the dispatch can answer in Sand (question route human).
      const asking = await tx.all<{
        project_id: string; item_id: string; title: string; id: string; session_id: string; kind: string; opened_at: string;
      }>(
        `SELECT d.project_id, d.item_id, w.title, d.id, d.session_id, r.kind, r.opened_at
         FROM sand_requests r JOIN dispatches d ON r.ref_kind = 'dispatch' AND d.id = r.ref_id AND d.session_id = r.session_id
         JOIN work_items w ON w.id = d.item_id
         JOIN project_members m ON m.project_id = d.project_id AND m.user_id = d.requested_by JOIN projects p ON p.id = d.project_id
         WHERE p.tenant_id = ? AND d.requested_by = ? AND d.state = 'active'
         ORDER BY r.opened_at, r.request_id`, caller.tenant, caller.id,
      );
      const seen = new Set<string>();
      for (const row of asking) {
        if (seen.has(row.id)) continue;
        seen.add(row.id);
        cards.push({
          kind: "dispatch_question", projectId: row.project_id, itemId: row.item_id, title: row.title, dispatchId: row.id,
          sessionId: row.session_id, requestKind: row.kind, since: row.opened_at,
        });
      }
      return cards;
    });
  }

  /** Called by the existing sweep interval and directly by tests. Network failures leave durable work unchanged. */
  async tick(now = this.now()): Promise<void> {
    if (!this.sand || this.ticking) return;
    this.ticking = true;
    try {
      await this.processPendingStops();
      const due = await this.db.all<DispatchRow>("SELECT * FROM dispatches WHERE state = 'retry_wait' AND next_at <= ? ORDER BY next_at, id", now.toISOString());
      for (const row of due) {
        await this.db.tx(async (tx) => {
          const current = await this.getRow(tx, row.id);
          if (current.state !== "retry_wait" || !current.next_at || current.next_at > now.toISOString()) return;
          const settings = settingsView(await tx.get<SettingsRow>("SELECT * FROM dispatch_settings WHERE project_id = ?", current.project_id));
          await this.move(tx, current, {
            state: "requested", cause: "retry_due", result: null, nextAt: null,
            sessionId: null, promptId: null, claimNumber: null, startLimitMs: settings.startLimitMs,
          }, DISPATCH_ACTOR);
        });
      }
      const requested = await this.db.all<DispatchRow>("SELECT * FROM dispatches WHERE state = 'requested' ORDER BY created_at, id");
      for (const row of requested) await this.driveRequested(row.id, now).catch(() => {});
      await this.processPendingStops();
    } finally {
      this.ticking = false;
    }
  }


  /**
   * Reconcile (orchestra-6.md section 9.3): the timers stop while the service sleeps, so at start and when a person
   * reads, apply what is due (retries, start limits, stops) and read the state of each active dispatch from Sand.
   * False when Sand did not answer for each active dispatch (the next call tries again).
   */
  async reconcile(now = this.now()): Promise<boolean> {
    if (!this.sand) return true;
    await this.tick(now);
    return this.pollAllActive();
  }

  private async stateStartedAt(row: DispatchRow): Promise<number> {
    const transition = await this.db.get<{ at: string }>(
      `SELECT at FROM dispatch_transitions WHERE dispatch_id = ? AND "to" = 'requested' ORDER BY at DESC, id DESC LIMIT 1`, row.id,
    );
    return Date.parse(transition?.at ?? row.created_at);
  }

  private async driveRequested(dispatchId: string, now = this.now()): Promise<void> {
    if (!this.sand || this.driving.has(dispatchId)) return;
    this.driving.add(dispatchId);
    try {
      let row = await this.db.get<DispatchRow>("SELECT * FROM dispatches WHERE id = ?", dispatchId);
      if (!row || row.state !== "requested") return;
      const expired = now.getTime() - await this.stateStartedAt(row) >= Number(row.start_limit_ms);
      if (!row.session_id && expired) {
        await this.settleStartFailed(row, "start_failed");
        return;
      }
      if (!row.session_id) {
        const item = await this.db.get<ItemRow>(`${ITEM_SELECT} WHERE w.id = ?`, row.item_id);
        if (!item) {
          await this.settleStartFailed(row, "item_missing");
          return;
        }
        const tryNumber = Number(row.tries) + 1;
        const clientRequestId = tryNumber === 1 ? row.id : `${row.id}-${tryNumber}`;
        const repos = await this.db.all<{ repo_key: string; base_branch: string | null }>(
          "SELECT repo_key, base_branch FROM project_repos WHERE project_id = ? ORDER BY position, added_at, repo_key",
          row.project_id,
        );
        const policy = workerPolicy(row.item_id, repos.map((repo) => ({ repo: repo.repo_key })));
        let session: { sessionId: string; promptId: string };
        const capability = { kind: "dispatch" as const, refId: row.id, attempt: clientRequestId };
        const issue = { ...capability, projectId: row.project_id, personId: row.requested_by, itemId: row.item_id };
        await this.db.tx((tx) => issueCapability(tx, issue, this.time()));
        try {
          session = await this.sand.createSession({
            personId: row.requested_by,
            clientRequestId,
            projectId: row.project_id,
            itemId: row.item_id,
            dispatchId: row.id,
            labels: { "orchestra.project": row.project_id, "orchestra.item": row.item_id, "orchestra.dispatch": row.id },
            title: item.title,
            prompt: workerPrompt(item.description.trim() ? `${item.title}\n\n${item.description}` : item.title, policy),
            backend: this.options.backend,
            harness: this.options.harness,
            repos: repos.map((repo) => ({ repo: repo.repo_key, ...(repo.base_branch === null ? {} : { baseBranch: repo.base_branch }) })),
            policy,
            limits: { timeoutSeconds: WORKER_TIMEOUT_SECONDS },
          });
        } catch (error) {
          if (error instanceof SandApiError && error.noGrant) await this.hold(row, "no_grant");
          // A permanent refusal does not change on the next tick: hold with the reason, so a person sees it.
          else if (error instanceof SandApiError && error.permanent) await this.hold(row, error.holdReason);
          return;
        }
        if (!await this.saveSession(row.id, Number(row.version), tryNumber, session.sessionId, session.promptId, policy)) {
          await this.db.tx((tx) => revokeRef(tx, "dispatch", capability.refId, "dispatch_not_started", this.time()));
          try {
            await this.sand.stopSession(row.requested_by, session.sessionId, `orchestra-stop-${row.id}`);
            await this.finishRun(row.id, tryNumber, "cancelled");
          } catch { /* a durable stop_requested run is retried by the next sweep */ }
          return;
        }
        await bindCapabilitySession(this.db, capability, session.sessionId, this.time());
        row = await this.db.get<DispatchRow>("SELECT * FROM dispatches WHERE id = ?", dispatchId);
        if (!row || row.state !== "requested") return;
      }
      const claim = await this.work.claimForDispatch(row.item_id, row.session_id!);
      if (now.getTime() - await this.stateStartedAt(row) >= Number(row.start_limit_ms)) {
        await this.work.releaseForDispatch(row.item_id, row.session_id!, claim.claimNumber);
        await this.sand.stopSession(row.requested_by, row.session_id!, `orchestra-stop-${row.id}`);
        await this.settleStartFailed(row, "start_failed");
        return;
      }
      const activated = await this.db.tx(async (tx) => {
        const current = await this.getRow(tx, row!.id);
        if (current.state !== "requested" || current.session_id !== row!.session_id) return false;
        await this.move(tx, current, { state: "active", cause: "session_claimed", claimNumber: claim.claimNumber }, DISPATCH_ACTOR);
        return true;
      });
      if (!activated) {
        try { await this.work.releaseForDispatch(row.item_id, row.session_id!, claim.claimNumber); } catch { /* a work cancellation already released it */ }
        await this.sand.stopSession(row.requested_by, row.session_id!, `orchestra-stop-${row.id}`);
      } else {
        const sessionId = row.session_id!;
        const complete = await this.pollActive(row.id);
        const current = await this.db.get<{ state: string; session_id: string | null }>("SELECT state, session_id FROM dispatches WHERE id = ?", row.id);
        if (current?.state === "active" && current.session_id === sessionId) {
          this.fallbackPollAt.set(sessionId, this.now().getTime());
          if (complete) this.immediatePollPending.delete(sessionId);
          else this.immediatePollPending.add(sessionId);
        } else {
          this.immediatePollPending.delete(sessionId);
          this.fallbackPollAt.delete(sessionId);
        }
      }
    } catch (error) {
      if (error instanceof OrchestraError) {
        const row = await this.db.get<DispatchRow>("SELECT * FROM dispatches WHERE id = ?", dispatchId);
        if (row?.state === "requested" && row.session_id) {
          try { await this.sand?.stopSession(row.requested_by, row.session_id, `orchestra-stop-${row.id}`); } catch { /* retry via the next tick */ }
          await this.finishRun(row.id, Number(row.tries), "claim_failed");
          await this.settleStartFailed(row, "claim_failed");
        }
      } else {
        throw error;
      }
    } finally {
      this.driving.delete(dispatchId);
    }
  }

  private async settleStartFailed(row: DispatchRow, code: string): Promise<void> {
    const latest = await this.db.get<DispatchRow>("SELECT * FROM dispatches WHERE id = ?", row.id);
    if (!latest || latest.state !== "requested") return;
    if (latest.tries > 0) await this.finishRun(latest.id, Number(latest.tries), code);
    await this.db.tx(async (tx) => {
      const current = await this.getRow(tx, latest.id);
      if (current.state !== "requested") return;
      await this.move(tx, current, { state: "settled", cause: "start_failed", result: "start_failed", nextAt: null, claimNumber: null }, DISPATCH_ACTOR);
    });
  }

  private async hold(row: DispatchRow, reason: string): Promise<void> {
    await this.db.tx(async (tx) => {
      const current = await this.getRow(tx, row.id);
      if (current.state === "requested" || current.state === "active" || current.state === "retry_wait") {
        await this.move(tx, current, { state: "held", cause: reason, result: reason, nextAt: null, claimNumber: null }, DISPATCH_ACTOR);
      }
    });
  }

  private async pollActive(dispatchId: string): Promise<boolean> {
    const sand = this.sand;
    if (!sand) return false;
    const row = await this.db.get<DispatchRow>("SELECT * FROM dispatches WHERE id = ?", dispatchId);
    if (!row || row.state !== "active") return true;
    if (!row.session_id || !row.prompt_id || row.claim_number === null) return false;
    try {
      await this.work.renewForDispatch(row.item_id, row.session_id, Number(row.claim_number));
    } catch (error) {
      if (error instanceof OrchestraError && error.code === "claim_lost") {
        await this.settleClaimLost(row);
        return true;
      }
      return false;
    }
    let session: SandSessionState;
    let prompt: SandPromptState;
    try {
      session = await sand.getSessionState(row.requested_by, row.session_id);
      prompt = await sand.waitPrompt(row.requested_by, row.session_id, row.prompt_id);
    } catch (error) {
      if (error instanceof SandApiError && error.noGrant) {
        await this.releaseAndMoveActive(row, { state: "held", cause: "no_grant", result: "no_grant", nextAt: null, claimNumber: null }, "no_grant");
        return true;
      }
      return false;
    }
    // The snapshot also gives the pull requests of the session (Sand: the release after 0.35.0), with later changes.
    if (session.pullRequests && session.pullRequests.length > 0) {
      const pullRequests = session.pullRequests;
      await this.db.tx((tx) => savePullRequests(tx, row.session_id!, { kind: "dispatch", id: row.id }, pullRequests, this.time()));
    }
    if (prompt.status === "running" && prompt.sessionStatus !== "failed" && session.status !== "failed" && session.status !== "archived") return true;
    if (prompt.status === "done") {
      await this.submitAndSettleActive(row);
      return true;
    }
    // A Sand session limit ended the try: hold it with the reason (no retry: a new try would reach the same limit).
    const limit = sessionLimitCode(prompt.error?.trim());
    if (limit && (prompt.status === "interrupted" || prompt.status === "cancelled" || prompt.status === "failed")) {
      await this.releaseAndMoveActive(row, { state: "held", cause: limit, result: limit, nextAt: null, claimNumber: null }, limit);
      return true;
    }
    const code = failureCode(prompt.error);
    if (prompt.status === "cancelled" || prompt.status === "interrupted" || prompt.sessionStatus === "archived" || code === "cancelled") {
      await this.releaseAndMoveActive(row, { state: "settled", cause: "cancelled", result: "cancelled", nextAt: null, claimNumber: null }, "cancelled");
      return true;
    }
    const settings = settingsView(await this.db.get<SettingsRow>("SELECT * FROM dispatch_settings WHERE project_id = ?", row.project_id));
    const retry = Object.hasOwn(RETRYABLE_FAILURES, code) && Number(row.tries) <= settings.retryLimit;
    const nextAt = retry ? new Date(this.now().getTime() + settings.backoffStartMs * 2 ** Math.max(0, Number(row.tries) - 1)).toISOString() : null;
    await this.releaseAndMoveActive(row, {
      state: retry ? "retry_wait" : "held",
      cause: code,
      result: code,
      nextAt,
      claimNumber: null,
    }, code);
    return true;
  }
  private async getEventCursor(): Promise<number> {
    const row = await this.db.get<{ cursor: number | string }>("SELECT cursor FROM dispatch_event_cursor WHERE id = ?", EVENT_CURSOR_ID);
    return Number(row?.cursor ?? 0);
  }

  private async advanceEventCursorIn(tx: Tx, cursor: number): Promise<void> {
    await tx.run(
      `INSERT INTO dispatch_event_cursor (id, cursor) VALUES (?, ?)
       ON CONFLICT (id) DO UPDATE SET cursor = excluded.cursor WHERE dispatch_event_cursor.cursor < excluded.cursor`,
      EVENT_CURSOR_ID, cursor,
    );
  }

  private async currentEventRun(tx: Tx, dispatchId: string, event: ServiceEvent, promptRequired: boolean): Promise<DispatchRow | null> {
    const row = await tx.get<DispatchRow>("SELECT * FROM dispatches WHERE id = ?", dispatchId);
    if (!row || row.state !== "active" || row.session_id !== event.sessionId || Number(row.tries) < 1 ||
      (promptRequired && row.prompt_id !== event.promptId)) return null;
    const run = await tx.get<{ session_id: string; ended_at: string | null }>(
      "SELECT session_id, ended_at FROM dispatch_runs WHERE dispatch_id = ? AND try_number = ?", dispatchId, row.tries,
    );
    return run && run.session_id === event.sessionId && run.ended_at === null ? row : null;
  }

  private async readEventPages(after: number, label: string, wait: number): Promise<ServiceEvent[]> {
    const events: ServiceEvent[] = [];
    let cursor = after;
    let pageWait = wait;
    for (;;) {
      const page = await this.sand!.events(cursor, label, pageWait);
      for (const event of page.events) {
        if (!Number.isSafeInteger(event.cursor) || event.cursor <= cursor || typeof event.sessionId !== "string") {
          throw new Error("Sand returned an invalid event");
        }
        events.push(event);
      }
      if (!page.more) return events;
      if (page.cursor <= cursor) throw new Error("Sand event page did not advance its cursor");
      cursor = page.cursor;
      pageWait = 0;
    }
  }

  /** One fetch/process pass; useful for deterministic recovery and direct dispatch tests. */
  async consumeEventsOnce(wait = 0): Promise<void> {
    if (!this.sand) return;
    const after = await this.getEventCursor();
    let events: ServiceEvent[];
    try {
      events = await this.readEventPages(after, "", wait);
    } catch (error) {
      if (!(error instanceof SandApiError && error.status === 410 && error.code === "cursor_expired" && error.cursor !== null)) throw error;
      const cursor = error.cursor;
      if (!await this.pollAllActive()) throw new Error("Sand event cursor recovery poll was incomplete");
      if (this.leadEvents && !await this.leadEvents.recover(cursor)) throw new Error("Orchestra lead cursor recovery poll was incomplete");
      await this.db.tx((tx) => this.advanceEventCursorIn(tx, cursor));
      return;
    }
    events.sort((a, b) => a.cursor - b.cursor);
    for (const event of events) await this.consumeEvent(event);
    await this.pollActiveFallback();
  }

  private async consumeEvent(event: ServiceEvent): Promise<void> {
    if (event.cursor <= await this.getEventCursor()) return;
    // A stopped, deleted or lost Sand session ends the agent tool capability pinned to it (idempotent on replay). The end
    // of a prompt or of a session closes the open requests of the session.
    await this.db.tx(async (tx) => {
      await revokeForSandEvent(tx, event, this.time());
      await clearRequestsForEvent(tx, event);
    });
    if (isRequestEvent(event)) {
      await this.db.tx(async (tx) => {
        await applyRequestEvent(tx, event);
        await this.advanceEventCursorIn(tx, event.cursor);
      });
      return;
    }
    // A pull request of a session (Sand: the release after 0.35.0) of a dispatch, a lead thread or a delegated child.
    if (isPullRequestEvent(event)) {
      await this.db.tx(async (tx) => {
        await applyPullRequestEvent(tx, event);
        await this.advanceEventCursorIn(tx, event.cursor);
      });
      return;
    }
    if ((event.labels?.["orchestra.thread"] || event.labels?.["orchestra.delegation"]) && this.leadEvents && await this.leadEvents.consume(event)) return;
    const dispatchId = typeof event.labels?.["orchestra.dispatch"] === "string" ? event.labels["orchestra.dispatch"] : "";
    if (!dispatchId) {
      await this.db.tx((tx) => this.advanceEventCursorIn(tx, event.cursor));
      return;
    }
    const row = await this.db.get<DispatchRow>("SELECT * FROM dispatches WHERE id = ?", dispatchId);
    const promptEvent = event.type.startsWith("prompt.");
    if (!row || row.state !== "active" || row.session_id !== event.sessionId ||
      (promptEvent && row.prompt_id !== event.promptId)) {
      await this.db.tx((tx) => this.advanceEventCursorIn(tx, event.cursor));
      return;
    }
    const run = await this.db.get<{ session_id: string; ended_at: string | null }>(
      "SELECT session_id, ended_at FROM dispatch_runs WHERE dispatch_id = ? AND try_number = ?", row.id, row.tries,
    );
    if (!run || run.session_id !== event.sessionId || run.ended_at !== null) {
      await this.db.tx((tx) => this.advanceEventCursorIn(tx, event.cursor));
      return;
    }

    switch (event.type) {
      case "prompt.done":
        await this.settleEventSubmitted(row, event);
        break;
      case "session.stopped":
        await this.handleStoppedEvent(row, event);
        break;
      case "prompt.interrupted":
      case "prompt.canceled": {
        // A Sand session limit interrupts the prompt with the code `deadline` or `turn_limit`: hold with the reason.
        const limit = sessionLimitCode(event.errorCode);
        if (limit) {
          await this.releaseForEvent(row, event, { state: "held", cause: limit, result: limit, nextAt: null, claimNumber: null }, limit);
          break;
        }
        await this.releaseForEvent(row, event, {
          state: "settled", cause: "cancelled", result: "cancelled", nextAt: null, claimNumber: null,
        }, "cancelled");
        break;
      }
      case "session.ended": {
        // Sand ended the session at a limit (`errorCode`: the reason). Normally `prompt.interrupted` came first.
        const limit = sessionLimitCode(event.errorCode) ?? "session_ended";
        await this.releaseForEvent(row, event, { state: "held", cause: limit, result: limit, nextAt: null, claimNumber: null }, limit);
        break;
      }
      case "prompt.failed": {
        const code = failureCode(event.errorCode ?? null);
        if (code === "cancelled") {
          await this.releaseForEvent(row, event, {
            state: "settled", cause: "cancelled", result: "cancelled", nextAt: null, claimNumber: null,
          }, "cancelled");
          break;
        }
        await this.failEventRun(row, event, code);
        break;
      }
      case "session.deleted":
        await this.releaseForEvent(row, event, {
          state: "settled", cause: "cancelled", result: "cancelled", nextAt: null, claimNumber: null,
        }, "cancelled");
        break;
      case "sandbox.lost":
        await this.failEventRun(row, event, "sandbox_lost");
        break;
      default:
        await this.db.tx((tx) => this.advanceEventCursorIn(tx, event.cursor));
        this.markFeedVisible(event.sessionId);
        return;
    }
    const current = await this.db.get<{ state: string; session_id: string | null }>("SELECT state, session_id FROM dispatches WHERE id = ?", row.id);
    if (current?.state === "active" && current.session_id === event.sessionId) this.markFeedVisible(event.sessionId);
    else this.forgetFeedSession(event.sessionId);
  }

  private markFeedVisible(sessionId: string): void {
    this.immediatePollPending.delete(sessionId);
    this.fallbackPollAt.set(sessionId, this.fallbackPollAt.get(sessionId) ?? this.now().getTime());
  }

  private forgetFeedSession(sessionId: string): void {
    this.immediatePollPending.delete(sessionId);
    this.fallbackPollAt.delete(sessionId);
  }

  private async handleStoppedEvent(row: DispatchRow, event: ServiceEvent): Promise<void> {
    if (event.status === "failed") {
      await this.failEventRun(row, event, "unknown", false);
      return;
    }
    await this.db.tx((tx) => this.advanceEventCursorIn(tx, event.cursor));
  }

  private async settleEventSubmitted(row: DispatchRow, event: ServiceEvent, promptRequired = true): Promise<void> {
    try {
      await this.work.submitForDispatch(row.item_id, event.sessionId, Number(row.claim_number), async (tx) => {
        const current = await this.currentEventRun(tx, row.id, event, promptRequired);
        if (current) {
          await this.finishRunIn(tx, row.id, Number(current.tries), "submitted");
          await this.move(tx, current, { state: "settled", cause: "submitted", result: "submitted", nextAt: null, claimNumber: null }, DISPATCH_ACTOR);
        }
        await this.advanceEventCursorIn(tx, event.cursor);
      });
    } catch (error) {
      if (!(error instanceof OrchestraError && error.code === "claim_lost")) throw error;
      await this.settleEventClaimLost(row.id, event, promptRequired);
    }
  }

  private async releaseForEvent(
    row: DispatchRow,
    event: ServiceEvent,
    change: Change,
    endCode: string,
    promptRequired = event.type.startsWith("prompt."),
  ): Promise<void> {
    try {
      await this.work.releaseForDispatch(row.item_id, event.sessionId, Number(row.claim_number), async (tx) => {
        const current = await this.currentEventRun(tx, row.id, event, promptRequired);
        if (current) {
          await this.finishRunIn(tx, row.id, Number(current.tries), endCode);
          await this.move(tx, current, change, DISPATCH_ACTOR);
        }
        await this.advanceEventCursorIn(tx, event.cursor);
      });
    } catch (error) {
      if (!(error instanceof OrchestraError && error.code === "claim_lost")) throw error;
      await this.settleEventClaimLost(row.id, event, promptRequired);
    }
  }

  private async settleEventClaimLost(dispatchId: string, event: ServiceEvent, promptRequired = event.type.startsWith("prompt.")): Promise<void> {
    await this.db.tx(async (tx) => {
      const current = await this.currentEventRun(tx, dispatchId, event, promptRequired);
      if (current) {
        await tx.run(
          "UPDATE dispatch_runs SET end_code = 'stop_requested' WHERE dispatch_id = ? AND try_number = ? AND ended_at IS NULL",
          dispatchId, current.tries,
        );
        await this.move(tx, current, { state: "held", cause: "claim_lost", result: "claim_lost", nextAt: null, claimNumber: null }, DISPATCH_ACTOR);
      }
      await this.advanceEventCursorIn(tx, event.cursor);
    });
    await this.processPendingStops();
  }

  private async failEventRun(row: DispatchRow, event: ServiceEvent, code: string, promptRequired = event.type.startsWith("prompt.")): Promise<void> {
    const settings = settingsView(await this.db.get<SettingsRow>("SELECT * FROM dispatch_settings WHERE project_id = ?", row.project_id));
    const retry = Object.hasOwn(RETRYABLE_FAILURES, code) && Number(row.tries) <= settings.retryLimit;
    const nextAt = retry ? new Date(this.now().getTime() + settings.backoffStartMs * 2 ** Math.max(0, Number(row.tries) - 1)).toISOString() : null;
    await this.releaseForEvent(row, event, {
      state: retry ? "retry_wait" : "held", cause: code, result: code, nextAt, claimNumber: null,
    }, code, promptRequired);
  }

  private async pollAllActive(): Promise<boolean> {
    const active = await this.db.all<{ id: string; session_id: string }>("SELECT id, session_id FROM dispatches WHERE state = 'active' ORDER BY updated_at, id");
    const polledAt = this.now().getTime();
    let complete = true;
    for (const row of active) {
      try {
        if (!await this.pollActive(row.id)) {
          complete = false;
          continue;
        }
        const current = await this.db.get<{ state: string; session_id: string | null }>("SELECT state, session_id FROM dispatches WHERE id = ?", row.id);
        if (current?.state === "active" && current.session_id === row.session_id) {
          this.fallbackPollAt.set(row.session_id, polledAt);
          this.immediatePollPending.delete(row.session_id);
        } else {
          this.forgetFeedSession(row.session_id);
        }
      } catch {
        complete = false;
      }
    }
    return complete;
  }

  private async pollActiveFallback(at = this.now().getTime()): Promise<void> {
    const now = at;
    const active = await this.db.all<{ id: string; session_id: string; started_at: string }>(
      `SELECT d.id, d.session_id, r.started_at FROM dispatches d
       JOIN dispatch_runs r ON r.dispatch_id = d.id AND r.try_number = d.tries AND r.session_id = d.session_id
       WHERE d.state = 'active' ORDER BY r.started_at, d.id`,
    );
    const activeSessionIds = new Set(active.map((row) => row.session_id));
    for (const sessionId of this.immediatePollPending) if (!activeSessionIds.has(sessionId)) this.immediatePollPending.delete(sessionId);
    for (const sessionId of this.fallbackPollAt.keys()) if (!activeSessionIds.has(sessionId)) this.fallbackPollAt.delete(sessionId);
    for (const row of active) {
      const sessionId = row.session_id;
      const immediate = this.immediatePollPending.has(sessionId);
      const lastPollAt = this.fallbackPollAt.get(sessionId) ?? Date.parse(row.started_at);
      const interval = immediate ? 1_000 : EVENT_FALLBACK_MS;
      if (now - lastPollAt < interval) continue;
      const complete = await this.pollActive(row.id);
      const current = await this.db.get<{ state: string; session_id: string | null }>("SELECT state, session_id FROM dispatches WHERE id = ?", row.id);
      if (current?.state === "active" && current.session_id === sessionId) {
        this.fallbackPollAt.set(sessionId, now);
        if (complete) this.immediatePollPending.delete(sessionId);
      } else {
        this.forgetFeedSession(sessionId);
      }
    }
  }

  startEventConsumer(): () => Promise<void> {
    if (!this.sand) return async () => {};
    if (this.eventConsumer) throw new Error("the dispatch event consumer is already running");
    this.stopEventConsumerRequested = false;
    this.eventConsumer = this.runEventConsumer();
    return async () => {
      this.stopEventConsumerRequested = true;
      await this.eventConsumer;
      this.eventConsumer = null;
    };
  }

  private async waitForConsumer(milliseconds: number): Promise<void> {
    for (let remaining = milliseconds; remaining > 0 && !this.stopEventConsumerRequested; remaining -= 1_000) {
      await sleepFor(Math.min(remaining, 1_000));
    }
  }
  private async runEventConsumer(): Promise<void> {
    let retryDelay = EVENT_RETRY_START_MS;
    while (!this.stopEventConsumerRequested) {
      try {
        await this.consumeEventsOnce(EVENT_WAIT_SECONDS);
        retryDelay = EVENT_RETRY_START_MS;
      } catch {
        try {
          await this.pollActiveFallback();
        } catch {
          // Keep the feed retry/backoff even if a fallback poll also fails.
        }
        await this.waitForConsumer(retryDelay);
        retryDelay = Math.min(EVENT_RETRY_MAX_MS, retryDelay * 2);
      }
    }
  }


  async workItemCancelled(itemId: string): Promise<void> {
    await this.processPendingStops(itemId);
  }

  private async processPendingStops(itemId?: string): Promise<void> {
    if (!this.sand) return;
    const pending = await this.db.all<{ dispatch_id: string; session_id: string; requested_by: string; try_number: number; stop_code: string }>(
      `SELECT d.id AS dispatch_id, r.session_id, d.requested_by, r.try_number,
         CASE WHEN d.result = 'cancelled' THEN 'cancelled' ELSE 'claim_lost' END AS stop_code
       FROM dispatches d JOIN dispatch_runs r ON r.dispatch_id = d.id
       WHERE ((d.state = 'settled' AND d.result = 'cancelled') OR (d.state = 'held' AND d.result = 'claim_lost'))
         AND r.end_code = 'stop_requested' AND r.ended_at IS NULL AND (? IS NULL OR d.item_id = ?)
       ORDER BY r.started_at, d.id`, itemId ?? null, itemId ?? null,
    );
    for (const entry of pending) {
      try {
        await this.sand.stopSession(entry.requested_by, entry.session_id, `orchestra-stop-${entry.dispatch_id}`);
        await this.finishRun(entry.dispatch_id, Number(entry.try_number), entry.stop_code);
      } catch {
        // Retry on the next sweep. Sand errors contain no token in this path.
      }
    }
  }

  private async tryStop(row: DispatchRow): Promise<void> {
    if (!this.sand || !row.session_id) return;
    try {
      await this.sand.stopSession(row.requested_by, row.session_id, `orchestra-stop-${row.id}`);
      await this.db.tx(async (tx) => {
        await tx.run("UPDATE dispatch_runs SET ended_at = COALESCE(ended_at, ?), end_code = 'cancelled' WHERE dispatch_id = ? AND ended_at IS NULL", this.time(), row.id);
      });
    } catch {
      // The durable stop_requested run is picked up by the sweep.
    }
  }
}
