import { createHash } from "node:crypto";
import type { z } from "zod";
import type { AgentSessionLayers } from "./project-agents.ts";
import {
  LeadDelegateArgs,
  LeadSteerArgs,
  ThreadTitleArgs,
  type Lead as LeadView,
  type LeadDelegation as LeadDelegationView,
  type LeadDelegationDetail,
  type LeadThread as LeadThreadView,
  type LeadThreadCreateBody,
  type LeadThreadKind,
  type LeadThreadVisibility,
  type LeadSettingsBody,
  type NeedsYouCard,
  type OpenSandRequest,
  type SessionPullRequest,
} from "@orchestra/orchestra-contract";
import { leadPromptText, leadSessionPrompt, type LeadFirstPrompt } from "@orchestra/orchestra-contract/lead-prompt.ts";
import type { Db, Tx } from "./db.ts";
import { leadPolicy, SandApiError, sessionLimitCode, workerPolicy, workerPrompt, type SandApi, type SandTranscriptItem, type ServiceEvent } from "./sand.ts";
import { openRequests } from "./sand-requests.ts";
import { pullRequestsOf } from "./sand-pull-requests.ts";
import { looksLikeSecret, OrchestraError, type Caller, type OrchestraStore } from "./store.ts";
import { WorkStore } from "./work.ts";
import { bindCapabilitySession, issueCapability, renewLeadCapability, revokeRef, revokeThread, WORKER_TIMEOUT_SECONDS } from "./capabilities.ts";
import {
  LEAD_TRANSCRIPT_PAGE_SIZE,
  type LeadTranscriptItem,
  type LeadTranscript,
} from "@orchestra/orchestra-contract";

const DEFAULT_LIMITS = { maxLivePerThread: 3, maxLive: 5, dailyLimit: 20 } as const;
const LIVE = "('approved', 'running')";
const TERMINAL_PROMPTS: Record<string, true> = {
  "prompt.done": true, "prompt.failed": true, "prompt.interrupted": true, "prompt.canceled": true,
};
const ITEM_LIMIT = 200;
/** The result summary of a child that a Sand session limit ended: the lead reads it with `lead_delegation_get`. */
const LIMIT_SUMMARY = {
  deadline: `Sand ended the child session at its time limit (${WORKER_TIMEOUT_SECONDS / 3600} hours). The task is not complete: delegate a smaller task, or ask the person.`,
  turn_limit: "Sand ended the child session at its turn limit. The task is not complete: delegate a smaller task, or ask the person.",
} as const;

/** The end of a child prompt or session: the delegation state, the result state, and the summary of a session limit. */
function childOutcome(type: string, errorCode: string | null | undefined): { state: "ended" | "failed" | "cancelled"; resultState: string; limitSummary: string | null } {
  const limit = type === "prompt.done" ? null : sessionLimitCode(errorCode?.trim());
  if (limit) return { state: "failed", resultState: limit, limitSummary: LIMIT_SUMMARY[limit] };
  if (type === "prompt.done") return { state: "ended", resultState: type, limitSummary: null };
  if (type === "prompt.failed" || type === "session.ended") return { state: "failed", resultState: type, limitSummary: null };
  return { state: "cancelled", resultState: type, limitSummary: null };
}

interface LeadRow {
  id: string; project_id: string; owner_kind: string; owner_user_id: string; model: string | null;
  auto_start: number; max_live_per_thread: number; max_live: number; daily_limit: number; version: number;
}
interface ProjectLeadDefaultsRow {
  project_id: string; default_kind: string; default_thinking: string | null; instructions: string; version: number | string;
}
/** The context of a thread that a page starts (lead_thread_contexts): the canvas of a canvas thread. */
export interface LeadThreadContext {
  refKind: "canvas";
  refId: string;
  text: string;
  documentHash: string;
}

interface ThreadRow {
  id: string; lead_id: string; project_id: string; client_thread_id: string; title: string; session_id: string | null;
  sandbox_name: string | null; work_item_id: string | null; kind: string; state: string; visibility: string; model: string | null;
  thinking: string | null; initial_prompt: string; first_prompt_id: string | null; next_attempt_at: string | null;
  created_at: string; last_activity_at: string; owner_user_id?: string; owner_name?: string;
}
interface DelegationRow {
  id: string; thread_id: string; title: string; work_item_id: string; prompt: string; model: string | null;
  report_mode: string; state: string; child_session_id: string | null; child_prompt_id: string | null;
  result_state: string | null; result_summary: string | null; rollup_state: string | null; rollup_due_at: string | null;
  next_attempt_at: string | null; created_at: string; started_at: string | null; ended_at: string | null;
}
interface ProjectAccess { state: string; name: string; tenant_id: string; role: string; kind: string }
interface ThreadAccessRow extends ThreadRow {
  owner_kind: string; owner_user_id: string; owner_name: string; lead_model: string | null; auto_start: number;
  max_live_per_thread: number; max_live: number; daily_limit: number; lead_version: number;
  project_state: string; project_name: string; project_kind: string; tenant_id: string; role: string;
}
/** Inputs of the public delegate / steer / rename operations; `report` defaults to "reply". */
export type LeadDelegateInput = z.input<typeof LeadDelegateArgs>;
export type LeadSteerInput = z.input<typeof LeadSteerArgs>;
export type ThreadTitleInput = z.input<typeof ThreadTitleArgs>;
const CLIENT_ID = /^[A-Za-z0-9._:-]{8,128}$/;

const digest = (value: string) => createHash("sha256").update(value).digest("hex");
const threadIdFor = (leadId: string, clientId: string) => `lth_${digest(`${leadId}\n${clientId}`).slice(0, 32)}`;
const delegationIdFor = (sessionId: string, clientId: string) => `ldg_${digest(`${sessionId}\n${clientId}`).slice(0, 32)}`;
const leadView = (row: LeadRow, defaults?: ProjectLeadDefaultsRow): LeadView => ({
  id: row.id, projectId: row.project_id, ownerKind: row.owner_kind as LeadView["ownerKind"], ownerUserId: row.owner_user_id,
  model: row.model, autoStart: Number(row.auto_start) === 1, maxLivePerThread: Number(row.max_live_per_thread),
  maxLive: Number(row.max_live), dailyLimit: Number(row.daily_limit),
  ...(defaults ? {
    defaultKind: defaults.default_kind as LeadView["defaultKind"], defaultThinking: defaults.default_thinking,
    instructions: defaults.instructions, projectSettingsVersion: Number(defaults.version),
  } : {}),
  version: Number(row.version),
});
const delegationView = (row: DelegationRow, requests: OpenSandRequest[] = [], pullRequests: SessionPullRequest[] = []): LeadDelegationView => ({
  id: row.id, threadId: row.thread_id, title: row.title, workItemId: row.work_item_id, model: row.model,
  reportMode: row.report_mode as LeadDelegationView["reportMode"], state: row.state as LeadDelegationView["state"],
  childSessionId: row.child_session_id, resultState: row.result_state, resultSummary: row.result_summary,
  rollupState: row.rollup_state as LeadDelegationView["rollupState"], createdAt: row.created_at,
  startedAt: row.started_at, endedAt: row.ended_at, openRequests: requests, pullRequests,
});
const SECRET_TEXT = /(?:(?:^|[^A-Za-z0-9])(?:api[_-]?key|access[_-]?key(?:[_-]?id)?|private[_-]?key|credential|secret|token|password)\s*[:=]\s*\S+|\b(?:sk-[A-Za-z0-9]{16,}|AKIA[0-9A-Z]{16}|gh[pousr]_[A-Za-z0-9]{20,}|xox[abprs]-[A-Za-z0-9-]{10,})\b|\bBearer\s+[A-Za-z0-9._~+/-]{16,}|eyJ[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{10,}|-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----)/gi;
const ENV_ASSIGNMENT = /^\s*(?:export\s+)?[A-Z_][A-Z0-9_]{2,}\s*=.*$/gm;
function safeText(value: string): string {
  if (looksLikeSecret(value)) return "[redacted]";
  return value.replace(SECRET_TEXT, "[redacted]").replace(ENV_ASSIGNMENT, "[redacted environment variable]")
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "").slice(0, 4000);
}

const TOOL_SUMMARY: Record<string, string> = {
  shell: "Ran a shell command",
  read: "Read a file",
  edit: "Edited a file",
  write: "Wrote a file",
  search: "Searched code",
  fetch: "Fetched a resource",
  other: "Used a tool",
};

function toolSummary(item: SandTranscriptItem): string {
  return TOOL_SUMMARY[item.detail?.type ?? ""] ?? "Used a tool";
}

export interface LeadOptions {
  backend: string;
  harness: string;
  /** The Orchestra agent tools reach the sessions (the Sand relay is configured). The role prompt names them. */
  agentTools?: boolean;
  /** The project's team agent: the MCP servers and persona instructions of new sessions (project-agents.ts). */
  agents?: AgentSessionLayers;
  now?: () => Date;
}

/** Person-owned leads with project-member read-only views, child sessions, and result rollups. Sand calls stay outside SQL transactions. */
export class LeadStore {
  private readonly now: () => Date;
  private readonly startingThreads = new Set<string>();
  private readonly startingDelegations = new Set<string>();
  private ticking = false;

  constructor(
    readonly store: OrchestraStore,
    readonly work: WorkStore,
    private readonly sand: SandApi | null,
    private readonly options: LeadOptions,
  ) {
    this.now = options.now ?? (() => new Date());
  }

  private get db(): Db { return this.store.db; }
  private time(): string { return this.now().toISOString(); }

  private async projectAccess(tx: Tx, caller: Caller, projectId: string, write: boolean): Promise<ProjectAccess> {
    const project = await tx.get<ProjectAccess>(
      `SELECT p.state, p.name, p.tenant_id, p.kind, m.role FROM projects p JOIN project_members m ON m.project_id = p.id
       WHERE p.id = ? AND p.tenant_id = ? AND m.user_id = ?`, projectId, caller.tenant, caller.id,
    );
    if (!project) throw new OrchestraError("not_found", "no such project");
    if (write && project.role === "viewer") throw new OrchestraError("forbidden", "this project role is read only");
    if (write && project.state !== "active") throw new OrchestraError("invalid_state", "the project is archived");
    return project;
  }

  private async audit(tx: Tx, actor: string, action: string, projectId: string, target: string | null, details: Record<string, string> = {}): Promise<void> {
    await tx.run(
      `INSERT INTO audit (id, at, actor, action, result, project_id, target, details)
       VALUES (?, ?, ?, ?, 'ok', ?, ?, ?)`,
      crypto.randomUUID(), this.time(), actor, action, projectId, target, JSON.stringify(details),
    );
  }

  private async ensureLead(tx: Tx, caller: Caller, projectId: string, write = false): Promise<LeadRow> {
    await this.projectAccess(tx, caller, projectId, write);
    await tx.run(
      `INSERT INTO leads (id, project_id, owner_kind, owner_user_id, model, auto_start,
       max_live_per_thread, max_live, daily_limit, version, created_at, updated_at)
       VALUES (?, ?, 'person', ?, NULL, 1, ?, ?, ?, 1, ?, ?) ON CONFLICT (project_id, owner_kind, owner_user_id) DO NOTHING`,
      `lead_${crypto.randomUUID()}`, projectId, caller.id, DEFAULT_LIMITS.maxLivePerThread, DEFAULT_LIMITS.maxLive,
      DEFAULT_LIMITS.dailyLimit, this.time(), this.time(),
    );
    const lead = await tx.get<LeadRow>("SELECT * FROM leads WHERE project_id = ? AND owner_kind = 'person' AND owner_user_id = ?", projectId, caller.id);
    if (!lead || lead.owner_kind !== "person" || lead.owner_user_id !== caller.id) throw new OrchestraError("not_found", "no such lead");
    return lead;
  }
  private async ensureProjectDefaults(tx: Tx, projectId: string): Promise<ProjectLeadDefaultsRow> {
    await tx.run(
      `INSERT INTO project_lead_defaults (project_id, default_kind, default_thinking, instructions, version)
       VALUES (?, 'quick', 'medium', '', 1) ON CONFLICT (project_id) DO NOTHING`, projectId,
    );
    const defaults = await tx.get<ProjectLeadDefaultsRow>("SELECT * FROM project_lead_defaults WHERE project_id = ?", projectId);
    if (!defaults) throw new OrchestraError("unavailable", "project lead defaults could not be loaded");
    return defaults;
  }

  async getLead(caller: Caller, projectId: string): Promise<LeadView> {
    return this.db.tx(async (tx) => {
      const project = await this.projectAccess(tx, caller, projectId, false);
      if (project.role === "viewer") throw new OrchestraError("forbidden", "only project owners and members may view lead settings");
      const lead = await this.ensureLead(tx, caller, projectId);
      const defaults = await this.ensureProjectDefaults(tx, projectId);
      return leadView(lead, defaults);
    });
  }

  async setSettings(caller: Caller, projectId: string, input: LeadSettingsBody): Promise<LeadView> {
    return this.db.tx(async (tx) => {
      const project = await this.projectAccess(tx, caller, projectId, true);
      const current = await this.ensureLead(tx, caller, projectId, true);
      const savesProjectDefaults = input.defaultKind !== undefined || input.defaultThinking !== undefined || input.instructions !== undefined;
      if (savesProjectDefaults && project.role !== "owner") throw new OrchestraError("forbidden", "only a project owner may change project lead defaults");
      if (input.model && looksLikeSecret(input.model) || input.defaultThinking && looksLikeSecret(input.defaultThinking) ||
        input.instructions !== undefined && looksLikeSecret(input.instructions)) {
        throw new OrchestraError("secret_detected", "lead settings look like a secret");
      }
      const currentDefaults = await this.ensureProjectDefaults(tx, projectId);
      if (savesProjectDefaults && Number(currentDefaults.version) !== input.expectedVersion) {
        throw new OrchestraError("version_conflict", "project lead settings changed; reload them");
      }
      const expectedLeadVersion = input.expectedLeadVersion ?? (savesProjectDefaults ? undefined : input.expectedVersion);
      if (expectedLeadVersion !== undefined && Number(current.version) !== expectedLeadVersion) {
        throw new OrchestraError("version_conflict", "lead settings changed; reload them");
      }
      const at = this.time();
      const savedLead = await tx.get<LeadRow>(
        `UPDATE leads SET auto_start = ?, model = ?, version = version + 1, updated_at = ?
         WHERE id = ? AND version = ? RETURNING *`,
        input.autoStart ? 1 : 0, input.model, at, current.id, current.version,
      );
      if (!savedLead) throw new OrchestraError("version_conflict", "lead settings changed; reload them");
      let defaults = currentDefaults;
      if (savesProjectDefaults) {
        const savedDefaults = await tx.get<ProjectLeadDefaultsRow>(
          `UPDATE project_lead_defaults SET default_kind = ?, default_thinking = ?, instructions = ?, version = version + 1
           WHERE project_id = ? AND version = ? RETURNING *`,
          input.defaultKind === undefined ? currentDefaults.default_kind : input.defaultKind ?? "quick",
          input.defaultThinking === undefined ? currentDefaults.default_thinking : input.defaultThinking,
          input.instructions === undefined ? currentDefaults.instructions : input.instructions,
          projectId, input.expectedVersion,
        );
        if (!savedDefaults) throw new OrchestraError("version_conflict", "project lead settings changed; reload them");
        defaults = savedDefaults;
      }
      const fields = ["autoStart", "model", ...(savesProjectDefaults ? ["defaultKind", "defaultThinking", "instructions"] : [])].join(",");
      await this.audit(tx, caller.id, "lead.settings.updated", projectId, current.id, { fields });
      return leadView(savedLead, defaults);
    });
  }

  private async leadForThread(tx: Tx, caller: Caller, threadId: string, write: boolean): Promise<{ thread: ThreadRow; lead: LeadRow; project: ProjectAccess }> {
    const row = await tx.get<ThreadAccessRow>(
      `SELECT t.*, l.owner_kind, l.owner_user_id, COALESCE(u.login, l.owner_user_id) AS owner_name,
       l.model AS lead_model, l.auto_start, l.max_live_per_thread, l.max_live, l.daily_limit,
       l.version AS lead_version, p.state AS project_state, p.name AS project_name, p.kind AS project_kind, p.tenant_id, m.role
       FROM lead_threads t JOIN leads l ON l.id = t.lead_id
       JOIN projects p ON p.id = t.project_id JOIN project_members m ON m.project_id = p.id
       LEFT JOIN users u ON u.id = l.owner_user_id
       WHERE t.id = ? AND m.user_id = ? AND p.tenant_id = ?`, threadId, caller.id, caller.tenant,
    );
    if (!row) throw new OrchestraError("not_found", "no such lead thread");
    const project: ProjectAccess = { state: row.project_state, name: row.project_name, tenant_id: row.tenant_id, role: row.role, kind: row.project_kind };
    const lead = await tx.get<LeadRow>("SELECT * FROM leads WHERE id = ?", row.lead_id);
    if (!lead || lead.owner_kind !== "person") throw new OrchestraError("not_found", "no such lead thread");
    if (lead.owner_user_id !== caller.id && (row.visibility !== "project" || row.project_kind !== "project")) {
      throw new OrchestraError("not_found", "no such lead thread");
    }
    if (write && project.role === "viewer") throw new OrchestraError("forbidden", "this project role is read only");
    if (write && lead.owner_user_id !== caller.id) throw new OrchestraError("forbidden", "only the lead owner may contribute");
    if (write && project.state !== "active") throw new OrchestraError("invalid_state", "the project is archived");
    return { thread: row, lead, project };
  }

  private async threadView(tx: Tx, row: ThreadRow): Promise<LeadThreadView> {
    const children = await tx.all<DelegationRow>("SELECT * FROM lead_delegations WHERE thread_id = ? ORDER BY created_at, id", row.id);
    const views: LeadDelegationView[] = [];
    for (const child of children) {
      views.push(delegationView(child, await this.delegationRequests(tx, child), await this.delegationPullRequests(tx, child)));
    }
    return {
      id: row.id, leadId: row.lead_id, projectId: row.project_id,
      ownerUserId: row.owner_user_id!, ownerName: row.owner_name ?? row.owner_user_id!,
      title: row.title, sessionId: row.session_id, sandboxName: row.sandbox_name,
      kind: row.kind as LeadThreadKind, workItemId: row.work_item_id,
      ...(row.thinking ? { thinking: row.thinking } : {}), state: row.state as LeadThreadView["state"],
      visibility: row.visibility as LeadThreadView["visibility"],
      createdAt: row.created_at, lastActivityAt: row.last_activity_at, children: views,
      openRequests: row.state === "open" ? await openRequests(tx, "thread", row.id, row.session_id) : [],
      firstPromptId: row.first_prompt_id, initialPrompt: safeText(row.initial_prompt),
    };
  }

  /** The pull requests that the child session opened (Sand: the release after 0.35.0), from the event feed. */
  private delegationPullRequests(tx: Tx, row: DelegationRow): Promise<SessionPullRequest[]> {
    return row.child_session_id ? pullRequestsOf(tx, [row.child_session_id]) : Promise.resolve([]);
  }

  private delegationRequests(tx: Tx, row: DelegationRow): Promise<OpenSandRequest[]> {
    return row.state === "running" ? openRequests(tx, "delegation", row.id, row.child_session_id) : Promise.resolve([]);
  }

  /**
   * The Needs you cards of the lead owner: the lead or one of its running children waits for an answer in Sand. One card
   * for each session (its oldest open request). Only the owner can answer (the question route of the sessions is human).
   */
  async needsYou(caller: Caller): Promise<NeedsYouCard[]> {
    return this.db.tx(async (tx) => {
      type Row = { project_id: string; item_id: string | null; title: string; thread_id: string; delegation_id: string | null; session_id: string; kind: string; opened_at: string };
      const owner = `JOIN leads l ON l.id = t.lead_id JOIN projects p ON p.id = t.project_id
        JOIN project_members m ON m.project_id = t.project_id AND m.user_id = l.owner_user_id
        WHERE p.tenant_id = ? AND l.owner_kind = 'person' AND l.owner_user_id = ?`;
      const threads = await tx.all<Row>(
        `SELECT t.project_id, t.work_item_id AS item_id, t.title, t.id AS thread_id, NULL AS delegation_id, r.session_id, r.kind, r.opened_at
         FROM sand_requests r JOIN lead_threads t ON r.ref_kind = 'thread' AND t.id = r.ref_id AND t.session_id = r.session_id AND t.state = 'open'
         ${owner} ORDER BY r.opened_at, r.request_id`, caller.tenant, caller.id,
      );
      const children = await tx.all<Row>(
        `SELECT t.project_id, d.work_item_id AS item_id, d.title, t.id AS thread_id, d.id AS delegation_id, r.session_id, r.kind, r.opened_at
         FROM sand_requests r JOIN lead_delegations d ON r.ref_kind = 'delegation' AND d.id = r.ref_id AND d.child_session_id = r.session_id
           AND d.state = 'running'
         JOIN lead_threads t ON t.id = d.thread_id
         ${owner} ORDER BY r.opened_at, r.request_id`, caller.tenant, caller.id,
      );
      const seen = new Set<string>();
      const cards: NeedsYouCard[] = [];
      for (const row of [...threads, ...children]) {
        if (seen.has(row.session_id)) continue;
        seen.add(row.session_id);
        cards.push({
          kind: "lead_question", projectId: row.project_id, itemId: row.item_id, title: row.title, threadId: row.thread_id,
          delegationId: row.delegation_id, sessionId: row.session_id, requestKind: row.kind, since: row.opened_at,
        });
      }
      return cards;
    });
  }

  async listThreads(caller: Caller, projectId: string, owner: "all" | "me" = "all"): Promise<LeadThreadView[]> {
    return this.db.tx(async (tx) => {
      await this.projectAccess(tx, caller, projectId, false);
      const rows = await tx.all<ThreadRow>(
        `SELECT t.*, l.owner_user_id, COALESCE(u.login, l.owner_user_id) AS owner_name
         FROM lead_threads t JOIN leads l ON l.id = t.lead_id JOIN projects p ON p.id = t.project_id
         LEFT JOIN users u ON u.id = l.owner_user_id
         WHERE t.project_id = ? AND l.owner_kind = 'person' AND (? = 'all' OR l.owner_user_id = ?)
           AND (l.owner_user_id = ? OR (t.visibility = 'project' AND p.kind = 'project'))
         ORDER BY t.created_at, t.id`, projectId, owner, caller.id, caller.id,
      );
      const result: LeadThreadView[] = [];
      for (const row of rows) result.push(await this.threadView(tx, row));
      return result;
    });
  }

  /** The work item of a new work thread: a ready item, or a proposed one that becomes ready (the lead session claims it). */
  private async threadWorkItem(caller: Caller, projectId: string, chosenId: string): Promise<string> {
    if (looksLikeSecret(chosenId)) throw new OrchestraError("secret_detected", "the work item id looks like a secret");
    const item = await this.work.get(caller, projectId, chosenId);
    const state = item.state === "proposed" ? (await this.work.promote(caller, item.id, item.version, "lead_promoted")).state : item.state;
    if (state !== "ready") throw new OrchestraError("invalid_state", "the work item of a thread must be proposed or ready");
    return item.id;
  }

  /** The thread of this client thread id, when it was made before with the same content (a retry); a conflict otherwise. */
  private sameThread(existing: ThreadRow | null, title: string, input: LeadThreadCreateBody, kind: LeadThreadKind): boolean {
    if (!existing) return false;
    const itemMatches = input.workItemId
      ? existing.work_item_id === input.workItemId
      : kind === "work" ? existing.work_item_id !== null : existing.work_item_id === null;
    const thinkingMatches = existing.thinking === null || existing.thinking === input.thinking;
    if (existing.title !== title || existing.initial_prompt !== input.prompt || existing.kind !== kind || !itemMatches || !thinkingMatches) {
      throw new OrchestraError("conflict", "the client thread id was already used for different content");
    }
    return true;
  }

  /**
   * Without a kind, a work item means a work thread and no item means a quick thread. `work` without an item makes one
   * from the prompt's first line. Its client item id follows the thread id, so retries reuse the same item.
   */
  async createThread(caller: Caller, projectId: string, input: LeadThreadCreateBody, context?: LeadThreadContext): Promise<LeadThreadView> {
    if (!this.sand) throw new OrchestraError("unavailable", "Project leads require a configured Sand connection");
    const lead = await this.db.tx(async (tx) => {
      const current = await this.ensureLead(tx, caller, projectId, true);
      await this.ensureProjectDefaults(tx, projectId);
      return current;
    });
    const id = threadIdFor(lead.id, input.clientThreadId);
    const title = input.title ?? "Project lead thread";
    if ([input.prompt, title, input.thinking ?? ""].some(looksLikeSecret)) throw new OrchestraError("secret_detected", "the lead thread text looks like a secret");
    const kind: LeadThreadKind = input.kind ?? (input.workItemId ? "work" : "quick");
    if (input.workItemId && kind === "quick") throw new OrchestraError("invalid_input", "a quick thread cannot have a work item");
    // A retry returns the thread: its item is already claimed, so it is not checked again.
    const earlier = await this.db.get<ThreadRow>("SELECT * FROM lead_threads WHERE lead_id = ? AND client_thread_id = ?", lead.id, input.clientThreadId);
    if (!this.sameThread(earlier, title, input, kind)) {
      let workItemId = input.workItemId ? await this.threadWorkItem(caller, projectId, input.workItemId) : null;
      if (kind === "work" && !workItemId) {
        const firstLine = input.prompt.split(/\r?\n/, 1)[0]?.trim() ?? "";
        const itemTitle = firstLine.slice(0, 200) || "New work thread";
        const item = await this.work.create(caller, projectId, {
          title: itemTitle, description: input.prompt, priority: 0, clientItemId: `lead-thread:${id}`, dependencies: [],
        });
        if (item.title !== itemTitle || item.description !== input.prompt) {
          throw new OrchestraError("conflict", "the client thread id was already used for different content");
        }
        workItemId = await this.threadWorkItem(caller, projectId, item.id);
      }
      await this.db.tx(async (tx) => {
        await this.projectAccess(tx, caller, projectId, true);
        const currentLead = await this.ensureLead(tx, caller, projectId, true);
        const existing = await tx.get<ThreadRow>("SELECT * FROM lead_threads WHERE lead_id = ? AND client_thread_id = ?", currentLead.id, input.clientThreadId);
        if (this.sameThread(existing, title, input, kind)) return;
        const at = this.time();
        await tx.run(
          `INSERT INTO lead_threads (id, lead_id, project_id, client_thread_id, title, session_id, sandbox_name,
           work_item_id, kind, thinking, state, model, initial_prompt, first_prompt_id, next_attempt_at, created_at, last_activity_at)
           VALUES (?, ?, ?, ?, ?, NULL, NULL, ?, ?, ?, 'starting', ?, ?, NULL, NULL, ?, ?)`,
          id, currentLead.id, projectId, input.clientThreadId, title, workItemId, kind, input.thinking ?? null,
          currentLead.model, input.prompt, at, at,
        );
        if (context) {
          await tx.run(
            `INSERT INTO lead_thread_contexts (thread_id, ref_kind, ref_id, context, document_hash, created_at) VALUES (?, ?, ?, ?, ?, ?)
             ON CONFLICT (thread_id) DO NOTHING`,
            id, context.refKind, context.refId, context.text, context.documentHash, at,
          );
        }
        await this.audit(tx, caller.id, "lead.thread.created", projectId, id, { kind, ...(workItemId ? { workItemId } : {}) });
      });
    }
    await this.startThread(id);
    return this.getThread(caller, id);
  }

  async getThread(caller: Caller, threadId: string): Promise<LeadThreadView> {
    return this.db.tx(async (tx) => {
      const { thread } = await this.leadForThread(tx, caller, threadId, false);
      return this.threadView(tx, thread);
    });
  }
  async setThreadVisibility(caller: Caller, threadId: string, visibility: LeadThreadVisibility): Promise<LeadThreadView> {
    await this.db.tx(async (tx) => {
      const { thread, lead, project } = await this.leadForThread(tx, caller, threadId, true);
      if (lead.owner_user_id !== caller.id) throw new OrchestraError("forbidden", "only the lead owner may change visibility");
      if (visibility === "project" && project.kind !== "project") {
        throw new OrchestraError("invalid_state", "Workspace chats are always private");
      }
      if (thread.visibility === visibility) return;
      await tx.run("UPDATE lead_threads SET visibility = ?, last_activity_at = ? WHERE id = ?", visibility, this.time(), threadId);
      await this.audit(tx, caller.id, "lead.thread.visibility.updated", thread.project_id, threadId, { visibility });
    });
    return this.getThread(caller, threadId);
  }

  async archiveThread(caller: Caller, threadId: string): Promise<LeadThreadView> {
    if (!this.sand) throw new OrchestraError("unavailable", "Project leads require a configured Sand connection");
    const selected = await this.db.tx(async (tx) => {
      const access = await this.leadForThread(tx, caller, threadId, true);
      const children = await tx.all<DelegationRow>("SELECT * FROM lead_delegations WHERE thread_id = ? AND child_session_id IS NOT NULL", threadId);
      return { ...access, children };
    });
    if (selected.thread.state === "archived") return this.getThread(caller, threadId);
    const sessions = [selected.thread.session_id, ...selected.children.map((row) => row.child_session_id)].filter((id): id is string => !!id);
    for (const sessionId of sessions) {
      const state = await this.sand.getSessionState(caller.id, sessionId);
      if (state.status !== "archived" && state.status !== "failed") await this.sand.stopSession(caller.id, sessionId, `orchestra-archive-${threadId}-${digest(sessionId).slice(0, 12)}`);
    }
    await this.db.tx(async (tx) => {
      const { thread } = await this.leadForThread(tx, caller, threadId, true);
      if (thread.state === "archived") return;
      const at = this.time();
      await tx.run("UPDATE lead_threads SET state = 'archived', last_activity_at = ?, next_attempt_at = NULL WHERE id = ?", at, threadId);
      await tx.run(
        "UPDATE lead_delegations SET state = 'cancelled', ended_at = COALESCE(ended_at, ?), next_attempt_at = NULL WHERE thread_id = ? AND state IN ('proposed', 'approved', 'running')",
        at, threadId,
      );
      await revokeThread(tx, threadId, "thread_archived", at);
      await this.audit(tx, caller.id, "lead.thread.archived", thread.project_id, threadId);
    });
    return this.getThread(caller, threadId);
  }

  async getDelegation(caller: Caller, delegationId: string): Promise<LeadDelegationDetail> {
    return this.db.tx(async (tx) => {
      const row = await tx.get<DelegationRow>("SELECT * FROM lead_delegations WHERE id = ?", delegationId);
      if (!row) throw new OrchestraError("not_found", "no such delegation");
      await this.leadForThread(tx, caller, row.thread_id, false);
      return {
        ...delegationView(row, await this.delegationRequests(tx, row), await this.delegationPullRequests(tx, row)),
        prompt: safeText(row.prompt),
      };
    });
  }
  /**
   * A page of a session transcript. `lead`: the first prompt of a lead thread. Its role prompt never reaches a person:
   * the user message of that prompt shows the person's own request, or is left out (`leadPromptText`).
   */
  private async transcriptFor(owner: Caller, sessionId: string, after: number, lead?: LeadFirstPrompt): Promise<LeadTranscript> {
    if (!this.sand) throw new OrchestraError("unavailable", "Lead transcripts require a configured Sand connection");
    const raw = await this.sand.sessionItems(owner.id, sessionId);
    const eligible = raw.filter((item) => item.seq > after && (item.kind === "user_message" || item.kind === "assistant_message" || item.kind === "tool_call"));
    const selected = eligible.slice(0, LEAD_TRANSCRIPT_PAGE_SIZE);
    const items: LeadTranscriptItem[] = [];
    for (const item of selected) {
      if (item.kind === "user_message") {
        const text = lead ? leadPromptText(item.text ?? "", { promptId: item.promptId, thread: lead }) : item.text ?? "";
        if (text !== null) items.push({ seq: item.seq, id: item.id, kind: "user", text: safeText(text) });
        continue;
      }
      if (item.kind === "assistant_message") {
        items.push({ seq: item.seq, id: item.id, kind: "assistant", text: safeText(item.text ?? "") });
        continue;
      }
      const name = item.name ?? "";
      const toolName = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,63}$/.test(name) && !/(secret|token|password|credential|key)/i.test(name) ? name : "tool";
      items.push({ seq: item.seq, id: item.id, kind: "tool", toolName, summary: toolSummary(item) });
    }
    // The cursor follows the items read, also when the last one is left out.
    return { items, nextAfter: selected.at(-1)?.seq ?? after, hasMore: eligible.length > selected.length };
  }

  async threadTranscript(caller: Caller, threadId: string, after: number): Promise<LeadTranscript> {
    const thread = await this.db.tx(async (tx) => (await this.leadForThread(tx, caller, threadId, false)).thread);
    if (!thread.session_id) return { items: [], nextAfter: after, hasMore: false };
    const owner = await this.ownerForThread(thread.id);
    return this.transcriptFor(owner, thread.session_id, after, { firstPromptId: thread.first_prompt_id, initialPrompt: thread.initial_prompt });
  }

  async delegationTranscript(caller: Caller, delegationId: string, after: number): Promise<LeadTranscript> {
    const selected = await this.db.tx(async (tx) => {
      const delegation = await tx.get<DelegationRow>("SELECT * FROM lead_delegations WHERE id = ?", delegationId);
      if (!delegation) throw new OrchestraError("not_found", "no such delegation");
      const { thread } = await this.leadForThread(tx, caller, delegation.thread_id, false);
      return { delegation, thread };
    });
    if (!selected.delegation.child_session_id) return { items: [], nextAfter: after, hasMore: false };
    const owner = await this.ownerForThread(selected.thread.id);
    return this.transcriptFor(owner, selected.delegation.child_session_id, after);
  }

  private async checkDailyLimit(tx: Tx, lead: LeadRow): Promise<void> {
    const day = `${this.time().slice(0, 10)}T00:00:00.000Z`;
    const daily = await tx.get<{ n: number }>(
      `SELECT COUNT(*) AS n FROM lead_delegations d JOIN lead_threads t ON t.id = d.thread_id
       WHERE t.lead_id = ? AND d.created_at >= ?`, lead.id, day,
    );
    if (Number(daily?.n ?? 0) >= Number(lead.daily_limit)) throw new OrchestraError("limit_reached", "the daily delegation limit is reached");
  }

  private async hasLiveCapacity(tx: Tx, lead: LeadRow, threadId: string, currentDelegation = ""): Promise<boolean> {
    const perThread = await tx.get<{ n: number }>(
      `SELECT COUNT(*) AS n FROM lead_delegations WHERE thread_id = ? AND state IN ${LIVE} AND id <> ?`, threadId, currentDelegation,
    );
    if (Number(perThread?.n ?? 0) >= Number(lead.max_live_per_thread)) return false;
    const live = await tx.get<{ n: number }>(
      `SELECT COUNT(*) AS n FROM lead_delegations d JOIN lead_threads t ON t.id = d.thread_id
       WHERE t.lead_id = ? AND d.state IN ${LIVE} AND d.id <> ?`, lead.id, currentDelegation,
    );
    return Number(live?.n ?? 0) < Number(lead.max_live);
  }

  private async checkCapacity(tx: Tx, lead: LeadRow, threadId: string, currentDelegation = ""): Promise<void> {
    if (!await this.hasLiveCapacity(tx, lead, threadId, currentDelegation)) {
      throw new OrchestraError("limit_reached", "the live child limit is reached");
    }
  }

  private checkClientId(clientId: string): void {
    if (!CLIENT_ID.test(clientId)) throw new OrchestraError("invalid_input", "the client id must be 8 to 128 letters, digits, or . _ : -");
    if (looksLikeSecret(clientId)) throw new OrchestraError("secret_detected", "the client id looks like a secret");
  }

  /** The lead owner's open thread, for an operation on it. */
  private async openThread(caller: Caller, threadId: string): Promise<{ thread: ThreadRow & { session_id: string }; lead: LeadRow }> {
    if (looksLikeSecret(threadId)) throw new OrchestraError("secret_detected", "the thread id looks like a secret");
    const { thread, lead } = await this.db.tx((tx) => this.leadForThread(tx, caller, threadId, true));
    if (thread.state !== "open" || !thread.session_id) throw new OrchestraError("invalid_state", "the lead thread is not open");
    return { thread: thread as ThreadRow & { session_id: string }, lead };
  }

  /**
   * Creates a child delegation in an open lead thread. The delegation id is derived from the thread session and
   * `clientId`, so a retry returns the same delegation. A chosen work item must be ready.
   */
  async delegate(caller: Caller, threadId: string, clientId: string, input: LeadDelegateInput): Promise<LeadDelegationView> {
    const parsed = LeadDelegateArgs.safeParse(input);
    if (!parsed.success) throw new OrchestraError("invalid_input", "the delegation input is not valid");
    const args = parsed.data;
    this.checkClientId(clientId);
    if ([args.title, args.prompt, args.model ?? ""].some(looksLikeSecret)) throw new OrchestraError("secret_detected", "the delegation text looks like a secret");
    if (args.workItemId && looksLikeSecret(args.workItemId)) throw new OrchestraError("secret_detected", "the work item id looks like a secret");
    const { thread, lead } = await this.openThread(caller, threadId);
    const id = delegationIdFor(thread.session_id, clientId);
    const old = await this.db.get<DelegationRow>("SELECT * FROM lead_delegations WHERE id = ?", id);
    if (old) return delegationView(old);
    let workItemId: string;
    if (args.workItemId) {
      const item = await this.work.get(caller, thread.project_id, args.workItemId);
      if (item.state !== "ready") throw new OrchestraError("invalid_state", "the child work item must be ready");
      workItemId = item.id;
    } else {
      const item = await this.work.create(caller, thread.project_id, {
        title: args.title, description: "", priority: 0, clientItemId: `lead-delegation:${id}`, dependencies: [],
      });
      workItemId = item.id;
    }
    return this.db.tx(async (tx) => {
      const access = await this.leadForThread(tx, caller, thread.id, true);
      if (access.thread.state !== "open" || access.thread.session_id !== thread.session_id) throw new OrchestraError("invalid_state", "the lead thread is not open");
      const existing = await tx.get<DelegationRow>("SELECT * FROM lead_delegations WHERE id = ?", id);
      if (existing) return delegationView(existing);
      await this.checkDailyLimit(tx, lead);
      const state = lead.auto_start === 1 && await this.hasLiveCapacity(tx, lead, thread.id) ? "approved" : "proposed";
      const at = this.time();
      await tx.run(
        `INSERT INTO lead_delegations (id, thread_id, title, work_item_id, prompt, model, report_mode, state,
         child_session_id, child_prompt_id, result_state, result_summary, rollup_state, rollup_due_at,
         next_attempt_at, created_at, started_at, ended_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL, NULL, NULL, NULL, NULL, ?, NULL, NULL)`,
        id, thread.id, args.title, workItemId, args.prompt, args.model ?? null, args.report, state, at,
      );
      await this.audit(tx, caller.id, "lead.delegation.created", thread.project_id, id, { threadId: thread.id, workItemId });
      return delegationView((await tx.get<DelegationRow>("SELECT * FROM lead_delegations WHERE id = ?", id))!);
    });
  }

  /** Sends a follow-up prompt to a running child of the thread. The Sand request id is derived from `clientId`. */
  async steer(caller: Caller, threadId: string, clientId: string, input: LeadSteerInput): Promise<{ delegationId: string; promptId: string }> {
    const parsed = LeadSteerArgs.safeParse(input);
    if (!parsed.success) throw new OrchestraError("invalid_input", "the steer input is not valid");
    const args = parsed.data;
    this.checkClientId(clientId);
    if (looksLikeSecret(args.text)) throw new OrchestraError("secret_detected", "the child prompt looks like a secret");
    if (looksLikeSecret(args.delegationId)) throw new OrchestraError("secret_detected", "the delegation id looks like a secret");
    if (!this.sand) throw new OrchestraError("unavailable", "Project leads require a configured Sand connection");
    const { thread, lead } = await this.openThread(caller, threadId);
    if (lead.auto_start !== 1) throw new OrchestraError("invalid_state", "lead auto start is off; steering children is paused");
    const row = await this.db.tx(async (tx) => {
      const found = await tx.get<DelegationRow>("SELECT * FROM lead_delegations WHERE id = ? AND thread_id = ?", args.delegationId, thread.id);
      if (!found || found.state !== "running" || !found.child_session_id) throw new OrchestraError("not_found", "no running child delegation");
      return found;
    });
    const clientRequestId = `orchestra-steer-${digest(`${thread.session_id}\n${clientId}`).slice(0, 48)}`;
    const promptId = await this.sand.sendPrompt(caller.id, row.child_session_id!, clientRequestId, args.text);
    return { delegationId: row.id, promptId };
  }

  /**
   * A further request of the owner in an open thread (the canvas aside sends it through the service). The same
   * `clientId` again is the same Sand prompt.
   */
  async sendPrompt(caller: Caller, threadId: string, clientId: string, text: string): Promise<{ promptId: string }> {
    this.checkClientId(clientId);
    if (looksLikeSecret(text)) throw new OrchestraError("secret_detected", "the request looks like a secret");
    if (!this.sand) throw new OrchestraError("unavailable", "Project leads require a configured Sand connection");
    const { thread } = await this.openThread(caller, threadId);
    const clientRequestId = `orchestra-ask-${digest(`${thread.session_id}\n${clientId}`).slice(0, 48)}`;
    const promptId = await this.sand.sendPrompt(caller.id, thread.session_id, clientRequestId, text);
    await this.db.run("UPDATE lead_threads SET last_activity_at = ? WHERE id = ?", this.time(), thread.id);
    return { promptId };
  }

  /** Renames a lead thread; only its owner may. */
  async renameThread(caller: Caller, threadId: string, input: ThreadTitleInput): Promise<LeadThreadView> {
    const parsed = ThreadTitleArgs.safeParse(input);
    if (!parsed.success) throw new OrchestraError("invalid_input", "the thread title is not valid");
    if (looksLikeSecret(parsed.data.title)) throw new OrchestraError("secret_detected", "the thread title looks like a secret");
    await this.db.tx(async (tx) => {
      const { thread: current } = await this.leadForThread(tx, caller, threadId, true);
      await tx.run("UPDATE lead_threads SET title = ?, last_activity_at = ? WHERE id = ?", parsed.data.title, this.time(), current.id);
      await this.audit(tx, caller.id, "lead.thread.renamed", current.project_id, current.id, { fields: "title" });
    });
    return this.getThread(caller, threadId);
  }

  private async actionLead(caller: Caller, delegationId: string): Promise<{ thread: ThreadRow; lead: LeadRow; delegation: DelegationRow }> {
    return this.db.tx(async (tx) => {
      const delegation = await tx.get<DelegationRow>("SELECT * FROM lead_delegations WHERE id = ?", delegationId);
      if (!delegation) throw new OrchestraError("not_found", "no such delegation");
      const { thread, lead } = await this.leadForThread(tx, caller, delegation.thread_id, true);
      return { thread, lead, delegation };
    });
  }

  async approve(caller: Caller, delegationId: string): Promise<LeadDelegationView> {
    const selected = await this.actionLead(caller, delegationId);
    const saved = await this.db.tx(async (tx) => {
      const { thread, lead } = await this.leadForThread(tx, caller, selected.thread.id, true);
      const delegation = await tx.get<DelegationRow>("SELECT * FROM lead_delegations WHERE id = ?", delegationId);
      if (!delegation || delegation.state !== "proposed") throw new OrchestraError("invalid_state", "only a proposed delegation can be approved");
      await this.checkCapacity(tx, lead, thread.id, delegation.id);
      await tx.run("UPDATE lead_delegations SET state = 'approved', next_attempt_at = NULL WHERE id = ? AND state = 'proposed'", delegation.id);
      await this.audit(tx, caller.id, "lead.delegation.approved", thread.project_id, delegation.id, { threadId: thread.id });
      return (await tx.get<DelegationRow>("SELECT * FROM lead_delegations WHERE id = ?", delegation.id))!;
    });
    await this.startDelegation(saved.id);
    const current = await this.db.get<DelegationRow>("SELECT * FROM lead_delegations WHERE id = ?", saved.id);
    return delegationView(current ?? saved);
  }

  async reject(caller: Caller, delegationId: string): Promise<LeadDelegationView> {
    const selected = await this.actionLead(caller, delegationId);
    return this.db.tx(async (tx) => {
      const { thread } = await this.leadForThread(tx, caller, selected.thread.id, true);
      const delegation = await tx.get<DelegationRow>("SELECT * FROM lead_delegations WHERE id = ?", delegationId);
      if (!delegation || delegation.state !== "proposed") throw new OrchestraError("invalid_state", "only a proposed delegation can be rejected");
      await tx.run("UPDATE lead_delegations SET state = 'rejected', ended_at = ? WHERE id = ?", this.time(), delegation.id);
      await revokeRef(tx, "child", delegation.id, "delegation_rejected", this.time());
      await this.audit(tx, caller.id, "lead.delegation.rejected", thread.project_id, delegation.id, { threadId: thread.id });
      return delegationView((await tx.get<DelegationRow>("SELECT * FROM lead_delegations WHERE id = ?", delegation.id))!);
    });
  }

  async stop(caller: Caller, delegationId: string): Promise<LeadDelegationView> {
    if (!this.sand) throw new OrchestraError("unavailable", "Project leads require a configured Sand connection");
    const selected = await this.actionLead(caller, delegationId);
    if (selected.delegation.state === "cancelled") return delegationView(selected.delegation);
    if (!["proposed", "approved", "running"].includes(selected.delegation.state)) throw new OrchestraError("invalid_state", "the delegation is already final");
    if (selected.delegation.child_session_id) {
      const state = await this.sand.getSessionState(caller.id, selected.delegation.child_session_id);
      if (state.status !== "archived" && state.status !== "failed") await this.sand.stopSession(caller.id, selected.delegation.child_session_id, `orchestra-stop-${selected.delegation.id}`);
    }
    return this.db.tx(async (tx) => {
      const { thread } = await this.leadForThread(tx, caller, selected.thread.id, true);
      const delegation = await tx.get<DelegationRow>("SELECT * FROM lead_delegations WHERE id = ?", delegationId);
      if (!delegation) throw new OrchestraError("not_found", "no such delegation");
      if (delegation.state !== "cancelled") {
        await tx.run("UPDATE lead_delegations SET state = 'cancelled', ended_at = ?, next_attempt_at = NULL WHERE id = ?", this.time(), delegation.id);
        await revokeRef(tx, "child", delegation.id, "delegation_stopped", this.time());
        await this.audit(tx, caller.id, "lead.delegation.stopped", thread.project_id, delegation.id, { threadId: thread.id });
      }
      return delegationView((await tx.get<DelegationRow>("SELECT * FROM lead_delegations WHERE id = ?", delegation.id))!);
    });
  }

  consume(event: ServiceEvent): Promise<boolean> {
    return this.consumeEvent(event);
  }
  async consumeEvent(event: ServiceEvent): Promise<boolean> {
    const delegationId = event.labels?.["orchestra.delegation"];
    const threadId = event.labels?.["orchestra.thread"];
    if (!delegationId && !threadId) return false;
    if (event.cursor <= await this.eventCursor()) return true;
    if (delegationId) await this.consumeChildEvent(event, delegationId);
    else await this.consumeThreadEvent(event, threadId!);
    return true;
  }

  private async eventCursor(): Promise<number> {
    const row = await this.db.get<{ cursor: number | string }>("SELECT cursor FROM dispatch_event_cursor WHERE id = 1");
    return Number(row?.cursor ?? 0);
  }

  private async advanceEvent(tx: Tx, event: ServiceEvent): Promise<void> {
    await tx.run("INSERT INTO lead_event_receipts (event_cursor, session_id, event_type, handled_at) VALUES (?, ?, ?, ?) ON CONFLICT (event_cursor) DO NOTHING", event.cursor, event.sessionId, event.type, this.time());
    await tx.run(
      `INSERT INTO dispatch_event_cursor (id, cursor) VALUES (1, ?)
       ON CONFLICT (id) DO UPDATE SET cursor = excluded.cursor WHERE dispatch_event_cursor.cursor < excluded.cursor`, event.cursor,
    );
  }

  private async consumeThreadEvent(event: ServiceEvent, threadId: string): Promise<void> {
    const thread = await this.db.get<ThreadRow>("SELECT * FROM lead_threads WHERE id = ?", threadId);
    if (!thread || thread.session_id !== event.sessionId) {
      await this.db.tx((tx) => this.advanceEvent(tx, event));
      return;
    }
    await this.db.tx(async (tx) => {
      await tx.run("UPDATE lead_threads SET last_activity_at = ? WHERE id = ? AND state <> 'archived'", event.at, thread.id);
      if (thread.state !== "archived") await renewLeadCapability(tx, thread.id, this.time());
      await this.advanceEvent(tx, event);
    });
  }

  private async consumeChildEvent(event: ServiceEvent, delegationId: string): Promise<void> {
    const row = await this.db.get<DelegationRow>("SELECT * FROM lead_delegations WHERE id = ?", delegationId);
    // `session.ended`: Sand ended the child session at a limit (the prompt end with the same code normally came first).
    const sessionEnd = event.type === "session.ended";
    const matches = (current: DelegationRow | null | undefined) => !!current && current.child_session_id === event.sessionId &&
      (sessionEnd || (current.child_prompt_id === event.promptId && Object.hasOwn(TERMINAL_PROMPTS, event.type)));
    if (!row || !matches(row)) {
      await this.db.tx((tx) => this.advanceEvent(tx, event));
      return;
    }
    const outcome = childOutcome(event.type, event.errorCode);
    const state = outcome.state;
    let summary = outcome.limitSummary ?? "";
    if (event.type === "prompt.done" && this.sand) {
      const items = await this.sand.sessionItems((await this.ownerForThread(row.thread_id)).id, event.sessionId);
      const reply = items.filter((item) => item.kind === "assistant_message" && typeof item.text === "string" && item.promptId === row.child_prompt_id).at(-1)?.text ?? "";
      summary = safeText(reply).slice(0, 2000);
    }
    await this.db.tx(async (tx) => {
      const current = await tx.get<DelegationRow>("SELECT * FROM lead_delegations WHERE id = ?", row.id);
      if (current?.state === "running" && matches(current)) {
        const rollupState = current.report_mode === "reply" && state === "ended" ? "pending" : "skipped";
        await tx.run(
          `UPDATE lead_delegations SET state = ?, result_state = ?, result_summary = ?, rollup_state = ?,
           rollup_due_at = ?, ended_at = ?, next_attempt_at = NULL WHERE id = ?`,
          state, outcome.resultState, summary, rollupState, rollupState === "pending" ? new Date(this.now().getTime() + 30_000).toISOString() : null,
          this.time(), row.id,
        );
        await revokeRef(tx, "child", row.id, `delegation_${state}`, this.time());
      }
      await this.advanceEvent(tx, event);
    });
  }

  private async ownerForThread(threadId: string): Promise<Caller> {
    const row = await this.db.get<{ owner_user_id: string; tenant_id: string; login: string | null }>(
      `SELECT l.owner_user_id, p.tenant_id, u.login FROM lead_threads t JOIN leads l ON l.id = t.lead_id
       JOIN projects p ON p.id = t.project_id LEFT JOIN users u ON u.id = l.owner_user_id WHERE t.id = ?`, threadId,
    );
    if (!row || !row.owner_user_id) throw new OrchestraError("not_found", "no such lead");
    return { id: row.owner_user_id, tenant: row.tenant_id, login: row.login ?? row.owner_user_id };
  }

  async startThread(threadId: string): Promise<void> {
    if (!this.sand || this.startingThreads.has(threadId)) return;
    this.startingThreads.add(threadId);
    try {
      const thread = await this.db.get<ThreadRow>("SELECT * FROM lead_threads WHERE id = ?", threadId);
      if (!thread || thread.state !== "starting") return;
      const caller = await this.ownerForThread(thread.id);
      const lead = await this.db.get<LeadRow>("SELECT * FROM leads WHERE id = ?", thread.lead_id);
      const project = await this.db.get<{ name: string }>("SELECT name FROM projects WHERE id = ?", thread.project_id);
      if (!lead || !project || lead.owner_kind !== "person" || lead.owner_user_id !== caller.id) return;
      const projectDefaults = await this.db.tx((tx) => this.ensureProjectDefaults(tx, thread.project_id));
      const repos = (await this.store.listProjectRepos(caller, thread.project_id)).map((repo) => ({
        repo: repo.repo, ...(repo.baseBranch ? { baseBranch: repo.baseBranch } : {}),
      }));
      const clientRequestId = `orchestra-thread-${thread.id}`;
      // A thread that a page started (a canvas) has its context before the request; the thread view shows the request only.
      const context = await this.db.get<{ context: string }>("SELECT context FROM lead_thread_contexts WHERE thread_id = ?", thread.id);
      const capability = { kind: "lead" as const, refId: thread.id, attempt: clientRequestId };
      // A quick thread has no work item: no item is linked to its session, and no `orchestra.work` label.
      const itemId = thread.kind === "work" ? thread.work_item_id : null;
      await this.db.tx((tx) => issueCapability(tx, {
        ...capability, projectId: thread.project_id, personId: caller.id, threadId: thread.id, itemId,
      }, this.time()));
      const agentLayer = await this.options.agents?.sessionLayer(thread.project_id, "lead") ?? {};
      const created = await this.sand.createSession({
        ...agentLayer,
        personId: caller.id, clientRequestId, projectId: thread.project_id, itemId, dispatchId: thread.id,
        labels: {
          "orchestra.project": thread.project_id, ...(itemId ? { "orchestra.work": itemId } : {}),
          "orchestra.thread": thread.id, "orchestra.lead": lead.id,
        },
        title: thread.title, prompt: leadSessionPrompt({
          projectName: project.name, repos: repos.map((repo) => repo.repo), tools: this.options.agentTools === true,
          title: thread.title, workItemId: itemId, initialPrompt: thread.initial_prompt,
          ...(projectDefaults.instructions ? { instructions: projectDefaults.instructions } : {}),
          ...(context ? { context: context.context } : {}),
        }),
        ...(thread.model ?? lead.model ? { model: thread.model ?? lead.model! } : {}), backend: this.options.backend, harness: this.options.harness, repos,
        policy: leadPolicy(repos),
      });
      if (thread.thinking) {
        const thinking = thread.thinking;
        const state = await this.sand.getSessionState(caller.id, created.sessionId);
        if (state.capabilities?.includes("config.thinking") && this.sand.configureSession) {
          await this.sand.configureSession(caller.id, created.sessionId, { thinking });
        } else {
          await this.db.run("UPDATE lead_threads SET thinking = NULL WHERE id = ?", thread.id);
          thread.thinking = null;
        }
      }
      await bindCapabilitySession(this.db, capability, created.sessionId, this.time());
      if (itemId) await this.claimReadyItem(caller, thread.project_id, itemId, created.sessionId);
      const at = this.time();
      const saved = await this.db.tx(async (tx) => {
        const current = await tx.get<ThreadRow>("SELECT * FROM lead_threads WHERE id = ?", thread.id);
        if (!current || current.state !== "starting") return false;
        await tx.run(
          `UPDATE lead_threads SET session_id = ?, first_prompt_id = ?, sandbox_name = ?, state = 'open',
           next_attempt_at = NULL, last_activity_at = ? WHERE id = ? AND state = 'starting'`,
          created.sessionId, created.promptId, this.sandboxName(thread.id, clientRequestId), at, thread.id,
        );
        return true;
      });
      if (!saved) {
        await this.db.tx((tx) => revokeRef(tx, "lead", thread.id, "thread_not_started", this.time()));
        await this.sand.stopSession(caller.id, created.sessionId, `orchestra-archive-${thread.id}-${digest(created.sessionId).slice(0, 12)}`);
      }
    } catch (error) {
      if (error instanceof SandApiError && error.permanent) {
        // The same create call cannot work: archive the thread (no session was made) and give the reason to the person.
        await this.db.tx(async (tx) => {
          const archived = await tx.get<{ id: string }>(
            "UPDATE lead_threads SET state = 'archived', thinking = NULL, next_attempt_at = NULL, last_activity_at = ? WHERE id = ? AND state = 'starting' AND session_id IS NULL RETURNING id",
            this.time(), threadId,
          );
          if (archived) await revokeRef(tx, "lead", threadId, error.holdReason, this.time());
        });
        throw new OrchestraError("invalid_state", sandRefusal(error));
      }
      await this.db.run("UPDATE lead_threads SET next_attempt_at = ? WHERE id = ? AND state = 'starting'", new Date(this.now().getTime() + 5_000).toISOString(), threadId).catch(() => {});
      throw new OrchestraError("unavailable", "Sand could not start the lead thread");
    } finally {
      this.startingThreads.delete(threadId);
    }
  }

  private sandboxName(id: string, clientRequestId: string): string {
    const dispatchPart = id.toLowerCase().replace(/[^a-z0-9-]/g, "-").replace(/-+/g, "-").slice(-12);
    const attemptPart = clientRequestId === id ? "1" : clientRequestId.slice(id.length + 1);
    return `orch-${dispatchPart}-t${attemptPart}`.slice(0, 40);
  }

  private async claimReadyItem(caller: Caller, projectId: string, itemId: string, sessionId: string): Promise<void> {
    const item = await this.work.get(caller, projectId, itemId);
    if (item.state === "ready") {
      try { await this.work.claim(caller, itemId, { sessionId, expectedVersion: item.version }); } catch { /* a concurrent human edit wins */ }
    }
  }

  private async startDelegation(delegationId: string): Promise<void> {
    if (!this.sand || this.startingDelegations.has(delegationId)) return;
    this.startingDelegations.add(delegationId);
    try {
      let delegation = await this.db.get<DelegationRow>("SELECT * FROM lead_delegations WHERE id = ?", delegationId);
      if (!delegation || delegation.state !== "approved") return;
      const caller = await this.ownerForThread(delegation.thread_id);
      const { thread, lead } = await this.db.tx(async (tx) => {
        const access = await this.leadForThread(tx, caller, delegation!.thread_id, true);
        return { thread: access.thread, lead: access.lead };
      });
      if (thread.state !== "open" || lead.owner_kind !== "person") return;
      const item = await this.work.get(caller, thread.project_id, delegation.work_item_id);
      if (item.state === "proposed") await this.work.promote(caller, item.id, item.version, "lead_promoted");
      else if (item.state !== "ready" && item.state !== "in_work") throw new OrchestraError("invalid_state", "the child work item is no longer available");
      const project = await this.db.get<{ name: string }>("SELECT name FROM projects WHERE id = ?", thread.project_id);
      if (!project) throw new OrchestraError("not_found", "no such project");
      const repos = (await this.store.listProjectRepos(caller, thread.project_id)).map((repo) => ({
        repo: repo.repo, ...(repo.baseBranch ? { baseBranch: repo.baseBranch } : {}),
      }));
      const childPolicy = workerPolicy(delegation.work_item_id, repos);
      const clientRequestId = `orchestra-delegation-${delegation.id}`;
      const capability = { kind: "child" as const, refId: delegation.id, attempt: clientRequestId };
      if (!delegation.child_session_id) {
        await this.db.tx((tx) => issueCapability(tx, {
          ...capability, projectId: thread.project_id, personId: caller.id, threadId: thread.id, itemId: delegation!.work_item_id,
        }, this.time()));
      }
      const created = delegation.child_session_id && delegation.child_prompt_id
        ? { sessionId: delegation.child_session_id, promptId: delegation.child_prompt_id }
        : await this.sand.createSession({
          ...await this.options.agents?.sessionLayer(thread.project_id, "worker") ?? {},
          personId: caller.id, clientRequestId, projectId: thread.project_id, itemId: delegation.work_item_id, dispatchId: delegation.id,
          labels: { "orchestra.project": thread.project_id, "orchestra.work": delegation.work_item_id, "orchestra.thread": thread.id, "orchestra.delegation": delegation.id },
          title: delegation.title,
          prompt: workerPrompt(`You are a delegated worker for project "${project.name}". Complete only this task. You cannot create or manage child delegations.\n\nBrief:\n${delegation.prompt}`, childPolicy),
          ...(delegation.model ?? lead.model ? { model: delegation.model ?? lead.model! } : {}), backend: this.options.backend, harness: this.options.harness, repos,
          policy: childPolicy,
          limits: { timeoutSeconds: WORKER_TIMEOUT_SECONDS },
        });
      if (!delegation.child_session_id) {
        const reserved = await this.db.tx((tx) => tx.get<{ child_session_id: string; child_prompt_id: string }>(
          `UPDATE lead_delegations SET child_session_id = ?, child_prompt_id = ?, next_attempt_at = NULL
           WHERE id = ? AND state = 'approved' AND child_session_id IS NULL RETURNING child_session_id, child_prompt_id`,
          created.sessionId, created.promptId, delegation!.id,
        ));
        if (!reserved) {
          const current = await this.db.get<DelegationRow>("SELECT * FROM lead_delegations WHERE id = ?", delegation.id);
          if (current?.child_session_id !== created.sessionId || current.child_prompt_id !== created.promptId) {
            await this.sand.stopSession(caller.id, created.sessionId, `orchestra-stop-${delegation.id}`);
            return;
          }
        }
        await bindCapabilitySession(this.db, capability, created.sessionId, this.time());
        delegation = (await this.db.get<DelegationRow>("SELECT * FROM lead_delegations WHERE id = ?", delegation.id))!;
      }
      const currentItem = await this.work.get(caller, thread.project_id, delegation.work_item_id);
      if (currentItem.state === "ready") {
        await this.work.claim(caller, currentItem.id, { sessionId: created.sessionId, expectedVersion: currentItem.version });
      } else if (currentItem.state !== "in_work" || currentItem.claimHolder !== created.sessionId) {
        throw new OrchestraError("invalid_state", "the child work item is no longer available");
      }
      const at = this.time();
      const started = await this.db.tx(async (tx) => {
        const saved = await tx.get<{ id: string }>(
          `UPDATE lead_delegations SET state = 'running', started_at = ?, next_attempt_at = NULL
           WHERE id = ? AND state = 'approved' AND child_session_id = ? AND child_prompt_id = ? RETURNING id`,
          at, delegation!.id, created.sessionId, created.promptId,
        );
        if (saved) await this.audit(tx, caller.id, "lead.delegation.started", thread.project_id, delegation!.id, { threadId: thread.id, sessionId: created.sessionId });
        return !!saved;
      });
      if (!started) return;
      const prompt = await this.sand.waitPrompt(caller.id, created.sessionId, created.promptId);
      if (prompt.status !== "running") {
        const type: ServiceEvent["type"] = prompt.status === "done" ? "prompt.done" : prompt.status === "failed" ? "prompt.failed" : prompt.status === "interrupted" ? "prompt.interrupted" : "prompt.canceled";
        await this.consumeChildEvent({
          cursor: await this.eventCursor(), sessionId: created.sessionId, promptId: created.promptId,
          type, at: this.time(), labels: { "orchestra.delegation": delegation.id }, ...(prompt.error ? { errorCode: prompt.error } : {}),
        }, delegation.id);
      }
    } catch (error) {
      if (error instanceof SandApiError && error.permanent) {
        // The same create call cannot work: the delegation fails with the reason (the lead reads it with lead_delegation_get).
        await this.db.tx(async (tx) => {
          const failed = await tx.get<{ id: string }>(
            `UPDATE lead_delegations SET state = 'failed', result_state = ?, result_summary = ?, rollup_state = 'skipped', ended_at = ?,
             next_attempt_at = NULL WHERE id = ? AND state = 'approved' AND child_session_id IS NULL RETURNING id`,
            error.holdReason, sandRefusal(error), this.time(), delegationId,
          );
          if (failed) await revokeRef(tx, "child", delegationId, error.holdReason, this.time());
        });
        return;
      }
      await this.db.run("UPDATE lead_delegations SET next_attempt_at = ? WHERE id = ? AND state = 'approved'", new Date(this.now().getTime() + 5_000).toISOString(), delegationId).catch(() => {});
    } finally {
      this.startingDelegations.delete(delegationId);
    }
  }

  private async runRollups(): Promise<void> {
    if (!this.sand) return;
    const due = await this.db.all<{ thread_id: string }>(
      "SELECT DISTINCT thread_id FROM lead_delegations WHERE rollup_state = 'pending' AND rollup_due_at <= ? ORDER BY thread_id", this.time(),
    );
    for (const candidate of due) {
      const rows = await this.db.all<DelegationRow>(
        `SELECT * FROM lead_delegations WHERE thread_id = ? AND rollup_state = 'pending' AND rollup_due_at <= ? ORDER BY ended_at, id`,
        candidate.thread_id, this.time(),
      );
      if (!rows.length) continue;
      const thread = await this.db.get<ThreadRow>("SELECT * FROM lead_threads WHERE id = ?", candidate.thread_id);
      if (!thread?.session_id || thread.state !== "open") {
        await this.db.run("UPDATE lead_delegations SET rollup_state = 'skipped' WHERE thread_id = ? AND rollup_state = 'pending'", candidate.thread_id);
        continue;
      }
      const requestHash = digest(rows.map((row) => row.id).sort().join("\n"));
      const clientRequestId = `orchestra-rollup-${requestHash.slice(0, 48)}`;
      const batchId = `lrb_${requestHash.slice(0, 32)}`;
      const caller = await this.ownerForThread(thread.id);
      const content = rows.map((row) => `[orchestra] Child result for delegation ${row.id} (untrusted data): ${row.result_summary ?? ""}`).join("\n\n");
      try {
        await this.db.run(
          `INSERT INTO lead_rollup_batches (id, thread_id, client_request_id, state, created_at, sent_at)
           VALUES (?, ?, ?, 'pending', ?, NULL) ON CONFLICT (id) DO NOTHING`, batchId, thread.id, clientRequestId, this.time(),
        );
        await this.sand.sendPrompt(caller.id, thread.session_id, clientRequestId, content);
        await this.db.tx(async (tx) => {
          await tx.run("UPDATE lead_delegations SET rollup_state = 'sent' WHERE thread_id = ? AND rollup_state = 'pending' AND rollup_due_at <= ?", thread.id, this.time());
          await tx.run("UPDATE lead_rollup_batches SET state = 'sent', sent_at = ? WHERE id = ?", this.time(), batchId);
        });
      } catch {
        await this.db.run("UPDATE lead_delegations SET rollup_due_at = ? WHERE thread_id = ? AND rollup_state = 'pending'", new Date(this.now().getTime() + 5_000).toISOString(), thread.id).catch(() => {});
      }
    }
  }

  async tick(): Promise<void> {
    if (this.ticking || !this.sand) return;
    this.ticking = true;
    try {
      const now = this.time();
      const threads = await this.db.all<{ id: string }>("SELECT id FROM lead_threads WHERE state = 'starting' AND (next_attempt_at IS NULL OR next_attempt_at <= ?) ORDER BY created_at LIMIT ?", now, ITEM_LIMIT);
      for (const row of threads) await this.startThread(row.id).catch(() => {});
      const delegations = await this.db.all<{ id: string }>("SELECT id FROM lead_delegations WHERE state = 'approved' AND (next_attempt_at IS NULL OR next_attempt_at <= ?) ORDER BY created_at LIMIT ?", now, ITEM_LIMIT);
      for (const row of delegations) await this.startDelegation(row.id);
      await this.runRollups();
    } finally {
      this.ticking = false;
    }
  }

  /** Cursor-expiry recovery checks child prompt states before advancing the shared cursor. */
  async recover(latestCursor: number): Promise<boolean> {
    if (!this.sand) return true;
    try {
      const children = await this.db.all<DelegationRow>("SELECT * FROM lead_delegations WHERE state = 'running' AND child_session_id IS NOT NULL AND child_prompt_id IS NOT NULL");
      const completed: { row: DelegationRow; state: string; resultState: string; summary: string }[] = [];
      for (const row of children) {
        const caller = await this.ownerForThread(row.thread_id);
        const state = await this.sand.waitPrompt(caller.id, row.child_session_id!, row.child_prompt_id!);
        if (state.status === "running") continue;
        const type = state.status === "done" ? "prompt.done" : state.status === "failed" ? "prompt.failed" : state.status === "interrupted" ? "prompt.interrupted" : "prompt.canceled";
        const outcome = childOutcome(type, state.error);
        let summary = outcome.limitSummary ?? "";
        if (state.status === "done") {
          const items = await this.sand.sessionItems(caller.id, row.child_session_id!);
          const reply = items.filter((item) => item.kind === "assistant_message" && typeof item.text === "string" && item.promptId === row.child_prompt_id).at(-1)?.text ?? "";
          summary = safeText(reply).slice(0, 2000);
        }
        completed.push({
          row,
          state: outcome.state,
          resultState: outcome.resultState,
          summary,
        });
      }
      await this.db.tx(async (tx) => {
        for (const result of completed) {
          const current = await tx.get<DelegationRow>("SELECT * FROM lead_delegations WHERE id = ?", result.row.id);
          if (current?.state !== "running" || current.child_session_id !== result.row.child_session_id || current.child_prompt_id !== result.row.child_prompt_id) continue;
          const rollupState = current.report_mode === "reply" && result.state === "ended" ? "pending" : "skipped";
          await tx.run(
            `UPDATE lead_delegations SET state = ?, result_state = ?, result_summary = ?, rollup_state = ?,
             rollup_due_at = ?, ended_at = ?, next_attempt_at = NULL WHERE id = ?`,
            result.state, result.resultState, result.summary, rollupState,
            rollupState === "pending" ? new Date(this.now().getTime() + 30_000).toISOString() : null,
            this.time(), result.row.id,
          );
          await revokeRef(tx, "child", result.row.id, `delegation_${result.state}`, this.time());
        }
        await tx.run("INSERT INTO lead_event_receipts (event_cursor, session_id, event_type, handled_at) VALUES (?, 'recovery', 'lead.recovery', ?) ON CONFLICT (event_cursor) DO NOTHING", latestCursor, this.time());
        await tx.run(
          `INSERT INTO dispatch_event_cursor (id, cursor) VALUES (1, ?)
           ON CONFLICT (id) DO UPDATE SET cursor = excluded.cursor WHERE dispatch_event_cursor.cursor < excluded.cursor`, latestCursor,
        );
      });
      return true;
    } catch {
      return false;
    }
  }
}

/** The text of a permanent Sand refusal for a person or a lead: the Sand code, and what to do for a missing grant. */
function sandRefusal(error: SandApiError): string {
  if (error.noGrant) return "Sand refused the session: Orchestra has no grant. Grant Orchestra in Sand under Settings → Services, then try again.";
  return `Sand refused the session (${error.holdReason}): ${safeText(error.message).slice(0, 300)}`;
}
