/**
 * The agent tools (O2): `POST /sand-relay/mcp`, a stateless MCP server (JSON-RPC 2.0, JSON answers only, no SSE).
 * Only Sand calls it, through its relay: an app token of Sand's managed identity (SandRelayAuth) and the relay headers
 * x-sand-user, x-sand-session and x-sand-labels. The labels select the capability (capabilities.ts); the capability kind
 * selects the tools (packages/orchestra-contract/src/agent-tools.ts). Every call checks the person, the capability, the
 * project role (write tools need owner or member of an active project) and the secret marks.
 *
 * Write tools take a clientId. The receipt (agent_tool_receipts, key capability + clientId) keeps a hash of the tool
 * and its arguments and the result: a retry gets the stored result, other arguments with the same clientId are a
 * conflict. A failed call can be tried again with the same clientId.
 *
 * Status codes: 404 when the relay is not configured (app.ts), 405 for a method other than POST, 401 for a token that
 * is not Sand's relay token, 403 when the person is not admitted or the session has no live capability. A tool error is
 * an MCP tool result with isError true and structuredContent {code, message}.
 */
import { createHash } from "node:crypto";
import {
  agentToolByName,
  agentToolInputSchema,
  agentToolsFor,
  type AgentToolDefinition,
  type AgentToolError,
  type WorkItem,
  type WorkState,
} from "@orchestra/orchestra-contract";
import type { z } from "zod";
import { AgentMemoryStore } from "./agent-memory.ts";
import { AuthError, type SandRelayAuth } from "./auth.ts";
import { CapabilityError, parseRelayLabels, resolveCapability, type CapabilityRow } from "./capabilities.ts";
import type { Db, Tx } from "./db.ts";
import type { CanvasLead } from "./canvas-lead.ts";
import type { LeadStore } from "./lead.ts";
import { looksLikeSecret, OrchestraError, type Caller } from "./store.ts";
import { addWorkComment } from "./work-comments.ts";
import type { WorkStore } from "./work.ts";

export const MCP_PROTOCOL_VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"] as const;
const MAX_BODY_BYTES = 1024 * 1024;

export interface RelayOptions {
  auth: SandRelayAuth;
  db: Db;
  work: WorkStore;
  lead: LeadStore;
  /** The tool canvas_propose; without it the tool answers `unavailable`. */
  canvasLead?: CanvasLead;
  version: string;
  now?: () => Date;
  log?: (line: string) => void;
}

interface Receipt {
  tool: string;
  payload_hash: string;
  status: "processing" | "applied" | "failed";
  result: string | null;
}

type JsonRpcId = string | number | null;

class ToolFailure extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
  }
}

const rpc = (id: JsonRpcId, result: unknown, status = 200) => Response.json({ jsonrpc: "2.0", id, result }, { status });
const rpcError = (id: JsonRpcId, code: number, message: string, status = 200, data?: unknown) =>
  Response.json({ jsonrpc: "2.0", id, error: { code, message, ...(data === undefined ? {} : { data }) } }, { status });

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");
const clientItemId = (sessionId: string, clientId: string) => `agent:${sha256(`${sessionId}\n${clientId}`)}`;

function strings(value: unknown, out: string[] = []): string[] {
  if (typeof value === "string") out.push(value);
  else if (Array.isArray(value)) value.forEach((entry) => strings(entry, out));
  else if (value && typeof value === "object") Object.values(value).forEach((entry) => strings(entry, out));
  return out;
}

async function writeAccess(tx: Tx, caller: Caller, projectId: string): Promise<void> {
  const project = await tx.get<{ state: string; role: string }>(
    `SELECT p.state, m.role FROM projects p JOIN project_members m ON m.project_id = p.id
     WHERE p.id = ? AND p.tenant_id = ? AND m.user_id = ?`,
    projectId, caller.tenant, caller.id,
  );
  if (!project) throw new OrchestraError("not_found", "no such project");
  if (project.role !== "owner" && project.role !== "member") throw new OrchestraError("forbidden", "only a project member may change work");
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

/** One row of work_list: a board card without its brief, with additive label and accountable-assignee fields. */
export interface WorkListRow {
  id: string;
  title: string;
  state: WorkState;
  priority: number;
  /** The session that holds the claim of the item, or null. */
  assignee: string | null;
  labels: NonNullable<WorkItem["labels"]>;
  sponsorUserId: string | null;
  agentAssignee: string | null;
  updatedAt: string;
  pullRequests: number;
}

const workListCursor = (item: { updatedAt: string; id: string }) => `${item.updatedAt}|${item.id}`;

/**
 * A page of work_list from the items of the project list (WorkStore.list, as GET /v1/projects/{id}/work): newest change
 * first, then by id. The cursor is the place of the last row, so a page stays in order when items change.
 */
export function workListPage(
  items: readonly WorkItem[],
  args: { state?: WorkState | WorkState[]; query?: string; limit: number; cursor?: string },
): { items: WorkListRow[]; next: string | null } {
  const at = args.cursor?.indexOf("|") ?? -1;
  if (args.cursor !== undefined && (at <= 0 || at === args.cursor.length - 1)) {
    throw new OrchestraError("invalid_input", "the cursor is not a work_list cursor");
  }
  const after = args.cursor === undefined ? null : { updatedAt: args.cursor.slice(0, at), id: args.cursor.slice(at + 1) };
  const states = args.state === undefined ? null : new Set(Array.isArray(args.state) ? args.state : [args.state]);
  const query = args.query?.toLowerCase();
  const sorted = items
    .filter((item) => (!states || states.has(item.state)) && (!query || item.title.toLowerCase().includes(query)))
    .sort((a, b) => (a.updatedAt === b.updatedAt ? (a.id < b.id ? 1 : a.id > b.id ? -1 : 0) : a.updatedAt < b.updatedAt ? 1 : -1));
  const rest = after
    ? sorted.filter((item) => item.updatedAt < after.updatedAt || (item.updatedAt === after.updatedAt && item.id < after.id))
    : sorted;
  const page = rest.slice(0, args.limit);
  return {
    items: page.map((item) => ({
      id: item.id,
      title: item.title,
      state: item.state,
      priority: item.priority,
      assignee: item.claimHolder,
      labels: item.labels ?? [],
      sponsorUserId: item.sponsorUserId ?? null,
      agentAssignee: item.agentAssignee ?? null,
      updatedAt: item.updatedAt,
      pullRequests: item.submission?.pullRequests.length ?? 0,
    })),
    next: rest.length > page.length ? workListCursor(page.at(-1)!) : null,
  };
}

export function createRelayHandler(options: RelayOptions): (request: Request) => Promise<Response> {
  const { auth, db, work, lead } = options;
  const now = options.now ?? (() => new Date());
  const time = () => now().toISOString();
  const log = options.log ?? (() => {});
  const memory = new AgentMemoryStore(db, now);
  const inFlight = new Map<string, Promise<unknown>>();

  async function callerOf(personId: string): Promise<Caller | null> {
    const row = await db.get<{ id: string; tenant_id: string; login: string }>("SELECT id, tenant_id, login FROM users WHERE id = ?", personId);
    return row ? { id: row.id, tenant: row.tenant_id, login: row.login } : null;
  }

  async function audit(capability: CapabilityRow, caller: Caller, tool: string, clientId: string | null, result: string): Promise<void> {
    await db.run(
      "INSERT INTO audit (id, at, actor, action, result, project_id, target, details) VALUES (?, ?, ?, 'agent_tool', ?, ?, ?, ?)",
      crypto.randomUUID(), time(), caller.id, result, capability.project_id, capability.id,
      JSON.stringify({ tool, clientId, kind: capability.kind, sessionId: capability.sand_session_id }),
    ).catch(() => {});
  }

  async function leadThread(capability: CapabilityRow): Promise<string> {
    const thread = await db.get<{ session_id: string | null }>("SELECT session_id FROM lead_threads WHERE id = ?", capability.ref_id);
    if (!thread || thread.session_id !== capability.sand_session_id) throw new OrchestraError("forbidden", "this session is not the session of the lead thread");
    return capability.ref_id;
  }

  async function execute(capability: CapabilityRow, caller: Caller, tool: string, args: Record<string, any>): Promise<unknown> {
    const projectId = capability.project_id;
    const sessionId = capability.sand_session_id!;
    switch (tool) {
      case "work_create": {
        if (capability.kind === "lead" && args.status !== "proposed") throw new OrchestraError("forbidden", "a lead creates proposed items only");
        const created = await work.createForSession(caller, projectId, {
          title: args.title, description: args.description, priority: args.priority,
          clientItemId: clientItemId(sessionId, args.clientId), dependencies: [],
        }, sessionId, args.status);
        const item = "item" in created ? created.item : created;
        await db.tx((tx) => requireSessionLink(tx, caller, projectId, item.id, sessionId));
        if (args.status === "proposed") return item;
        if ("item" in created) return created;
        if (item.state === "proposed") {
          const ready = await work.promote(caller, item.id, item.version, "session_promoted");
          return work.claim(caller, item.id, { sessionId, expectedVersion: ready.version });
        }
        if (item.state === "ready") return work.claim(caller, item.id, { sessionId, expectedVersion: item.version });
        if (item.state === "in_work" && item.claimHolder === sessionId && item.claimUntil) {
          if (Date.parse(item.claimUntil) <= now().getTime()) throw new OrchestraError("claim_lost", "the session's work claim expired");
          return { item, claimNumber: item.claimNumber, claimUntil: item.claimUntil };
        }
        throw new OrchestraError("invalid_transition", "the new item is no longer available for this session to claim");
      }
      case "work_update": {
        await db.tx((tx) => requireSessionLink(tx, caller, projectId, args.itemId, sessionId));
        const current = await work.get(caller, projectId, args.itemId);
        if (args.status !== undefined) {
          if (current.version !== args.expectedVersion) throw new OrchestraError("version_conflict", "the work item version changed");
          if (args.status === "in_work") return work.claim(caller, args.itemId, { sessionId, expectedVersion: args.expectedVersion });
          return work.submit(caller, args.itemId, { sessionId, claimNumber: args.claimNumber });
        }
        if (current.version !== args.expectedVersion) throw new OrchestraError("version_conflict", "the work item version changed");
        return work.update(caller, args.itemId, {
          expectedVersion: args.expectedVersion,
          title: args.title ?? current.title,
          description: args.description ?? current.description,
          priority: current.priority,
        });
      }
      case "work_comment":
        return addWorkComment(db, caller, projectId, sessionId, args.clientId, { itemId: args.itemId, text: args.text });
      case "work_get":
        return work.get(caller, projectId, args.itemId);
      case "work_list": {
        // The project of the capability only; the store checks that the person may read it (a viewer may).
        const one = typeof args.state === "string" ? args.state as WorkState : undefined;
        return workListPage(await work.list(caller, projectId, one), args as never);
      }
      case "memory_add":
        return memory.add(caller, projectId, sessionId, args.clientId, args.text);
      case "memory_list":
        return memory.list(caller, projectId, { limit: args.limit, before: args.before });
      case "lead_delegate": {
        const threadId = await leadThread(capability);
        const { clientId, ...input } = args;
        const delegation = await lead.delegate(caller, threadId, clientId, input as never);
        // The lead may comment on and read the item of its child.
        await db.run(
          `INSERT INTO agent_work_links (project_id, item_id, person_id, session_id, linked_at)
           VALUES (?, ?, ?, ?, ?) ON CONFLICT (session_id, item_id) DO NOTHING`,
          projectId, delegation.workItemId, caller.id, sessionId, time(),
        );
        return delegation;
      }
      case "lead_steer": {
        const threadId = await leadThread(capability);
        return lead.steer(caller, threadId, args.clientId, { delegationId: args.delegationId, text: args.text });
      }
      case "lead_delegation_get": {
        const threadId = await leadThread(capability);
        const delegation = await lead.getDelegation(caller, args.delegationId);
        if (delegation.threadId !== threadId) throw new OrchestraError("not_found", "no such delegation");
        return delegation;
      }
      case "thread_rename": {
        const threadId = await leadThread(capability);
        return lead.renameThread(caller, threadId, { title: args.title });
      }
      case "canvas_propose": {
        const threadId = await leadThread(capability);
        if (!options.canvasLead) throw new OrchestraError("unavailable", "this deployment does not keep canvas proposals");
        return options.canvasLead.propose(caller, projectId, threadId, { document: args.document, note: args.note });
      }
      default:
        throw new OrchestraError("invalid_input", "no such tool");
    }
  }

  /** A write call with its receipt. Concurrent calls with the same key wait for each other. */
  async function withReceipt(capability: CapabilityRow, tool: string, clientId: string, hash: string, run: () => Promise<unknown>): Promise<unknown> {
    const key = `${capability.id}\n${clientId}`;
    for (;;) {
      const pending = inFlight.get(key);
      if (!pending) break;
      await pending.catch(() => {});
    }
    const request = (async () => {
      const existing = await db.get<Receipt>(
        "SELECT tool, payload_hash, status, result FROM agent_tool_receipts WHERE capability_id = ? AND client_id = ?", capability.id, clientId,
      );
      if (existing && (existing.tool !== tool || existing.payload_hash !== hash)) {
        throw new ToolFailure("conflict", "the clientId was already used for a different call");
      }
      if (existing?.status === "applied") return JSON.parse(existing.result ?? "null");
      if (existing) {
        await db.run("UPDATE agent_tool_receipts SET status = 'processing' WHERE capability_id = ? AND client_id = ?", capability.id, clientId);
      } else {
        await db.run(
          `INSERT INTO agent_tool_receipts (capability_id, client_id, tool, payload_hash, status, result, created_at, completed_at)
           VALUES (?, ?, ?, ?, 'processing', NULL, ?, NULL) ON CONFLICT (capability_id, client_id) DO NOTHING`,
          capability.id, clientId, tool, hash, time(),
        );
        const stored = await db.get<Receipt>(
          "SELECT tool, payload_hash, status, result FROM agent_tool_receipts WHERE capability_id = ? AND client_id = ?", capability.id, clientId,
        );
        if (!stored || stored.tool !== tool || stored.payload_hash !== hash) throw new ToolFailure("conflict", "the clientId was already used for a different call");
        if (stored.status === "applied") return JSON.parse(stored.result ?? "null");
      }
      try {
        const result = await run();
        await db.run(
          "UPDATE agent_tool_receipts SET status = 'applied', result = ?, completed_at = ? WHERE capability_id = ? AND client_id = ?",
          JSON.stringify(result ?? null), time(), capability.id, clientId,
        );
        return result;
      } catch (error) {
        await db.run(
          "UPDATE agent_tool_receipts SET status = 'failed', completed_at = ? WHERE capability_id = ? AND client_id = ? AND status = 'processing'",
          time(), capability.id, clientId,
        ).catch(() => {});
        throw error;
      }
    })();
    inFlight.set(key, request);
    try {
      return await request;
    } finally {
      if (inFlight.get(key) === request) inFlight.delete(key);
    }
  }

  const toolResult = (value: unknown) => {
    const structured = value !== null && typeof value === "object" && !Array.isArray(value) ? value : { value };
    return { content: [{ type: "text", text: JSON.stringify(value) }], structuredContent: structured };
  };
  const toolError = (error: AgentToolError) => ({ content: [{ type: "text", text: `${error.code}: ${error.message}` }], structuredContent: error, isError: true });

  async function callTool(capability: CapabilityRow, caller: Caller, name: string, raw: unknown): Promise<unknown> {
    const tool = agentToolByName(name) as AgentToolDefinition;
    if (!tool.kinds.includes(capability.kind)) {
      return toolError({ code: "forbidden", message: `the tool ${name} is not for a ${capability.kind} session` });
    }
    const parsed = (tool.args as z.ZodType).safeParse(raw ?? {});
    if (!parsed.success) return toolError({ code: "invalid_input", message: parsed.error.issues.map((issue) => `${issue.path.join(".") || "arguments"}: ${issue.message}`).join("; ") });
    const args = parsed.data as Record<string, any>;
    const clientId: string | null = tool.write ? args.clientId : null;
    try {
      if (strings(args).some(looksLikeSecret)) throw new OrchestraError("secret_detected", "an argument looks like a secret");
      if (tool.write) await db.tx((tx) => writeAccess(tx, caller, capability.project_id));
      const result = tool.write
        ? await withReceipt(capability, name, clientId!, sha256(JSON.stringify({ tool: name, args })), () => execute(capability, caller, name, args))
        : await execute(capability, caller, name, args);
      if (tool.write) await audit(capability, caller, name, clientId, "ok");
      return toolResult(result);
    } catch (error) {
      if (error instanceof OrchestraError || error instanceof ToolFailure) {
        if (tool.write) await audit(capability, caller, name, clientId, error.code);
        return toolError({ code: error.code, message: error.message });
      }
      throw error;
    }
  }

  return async function handle(request: Request): Promise<Response> {
    if (request.method !== "POST") {
      return new Response(JSON.stringify({ error: { code: "invalid_input", message: "the MCP endpoint takes POST only" } }), {
        status: 405, headers: { allow: "POST", "content-type": "application/json" },
      });
    }
    const header = request.headers.get("authorization") ?? "";
    if (!header.toLowerCase().startsWith("bearer ")) return rpcError(null, -32001, "send the Sand relay token", 401);
    try {
      await auth.verify(header.slice(7).trim());
    } catch (error) {
      return rpcError(null, -32001, error instanceof AuthError ? error.message : "the relay token is not valid", 401);
    }
    const user = (request.headers.get("x-sand-user") ?? "").trim().toLowerCase();
    const session = (request.headers.get("x-sand-session") ?? "").trim();
    if (!user || !session) return rpcError(null, -32003, "the relay call has no x-sand-user or x-sand-session", 403, { code: "missing_labels" });
    if (!auth.personAllowed(user)) return rpcError(null, -32003, "this person is not admitted to Orchestra", 403, { code: "forbidden" });

    const text = await request.text();
    if (Buffer.byteLength(text, "utf8") > MAX_BODY_BYTES) return rpcError(null, -32600, "the request is too large", 413);
    let message: any;
    try {
      message = JSON.parse(text);
    } catch {
      return rpcError(null, -32700, "the body is not JSON", 400);
    }
    if (Array.isArray(message)) return rpcError(null, -32600, "batch requests are not supported", 400);
    if (!message || typeof message !== "object" || message.jsonrpc !== "2.0" || typeof message.method !== "string") {
      return rpcError(null, -32600, "not a JSON-RPC 2.0 request", 400);
    }
    const isNotification = !("id" in message);
    const id: JsonRpcId = isNotification ? null : message.id;

    const labels = parseRelayLabels(request.headers.get("x-sand-labels"));
    let capability: CapabilityRow;
    try {
      capability = await resolveCapability(db, { user, session, labels: labels ?? {} }, time());
    } catch (error) {
      if (error instanceof CapabilityError) return rpcError(id, -32003, error.message, 403, { code: error.code });
      throw error;
    }
    const caller = await callerOf(capability.person_id);
    if (!caller) return rpcError(id, -32003, "the person of the capability is not known to Orchestra", 403, { code: "wrong_person" });

    if (isNotification) return new Response(null, { status: 202 });
    const params = message.params && typeof message.params === "object" ? message.params : {};
    try {
      switch (message.method) {
        case "initialize": {
          const asked = typeof params.protocolVersion === "string" ? params.protocolVersion : "";
          const protocolVersion = (MCP_PROTOCOL_VERSIONS as readonly string[]).includes(asked) ? asked : MCP_PROTOCOL_VERSIONS[0];
          return rpc(id, {
            protocolVersion,
            capabilities: { tools: { listChanged: false } },
            serverInfo: { name: "orchestra", version: options.version },
            instructions: `Orchestra tools for this ${capability.kind} session. Write tools need a clientId; send the same clientId when you retry.`,
          });
        }
        case "ping":
          return rpc(id, {});
        case "tools/list":
          return rpc(id, {
            tools: agentToolsFor(capability.kind).map((tool) => ({
              name: tool.name, description: tool.description, inputSchema: agentToolInputSchema(tool),
            })),
          });
        case "tools/call": {
          const name = typeof params.name === "string" ? params.name : "";
          if (!agentToolByName(name)) return rpcError(id, -32602, `no such tool: ${name || "(none)"}`);
          return rpc(id, await callTool(capability, caller, name, params.arguments));
        }
        default:
          return rpcError(id, -32601, `no such method: ${message.method}`);
      }
    } catch (error) {
      log(`error: sand-relay ${message.method}: ${error instanceof Error ? error.stack ?? error.message : String(error)}`);
      return rpcError(id, -32603, "the service has an internal error", 500);
    }
  };
}
