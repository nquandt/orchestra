/**
 * The HTTP API of orchestra-control (slice 4: health, config, me, projects, members) and the web app under /app/.
 * The bodies are checked with the schemas of @orchestra/orchestra-contract.
 */
import { stat } from "node:fs/promises";
import { join, normalize, resolve, sep } from "node:path";
import {
  ArchiveProjectBody,
  CreateProjectBody,
  AddProjectRepoBody,
  DISPATCH_DETAIL_LIMIT,
  DispatchListQuery,
  DispatchSettingsBody,
  ProjectListQuery,
  RenameProjectBody,
  SetPreferencesBody,
  SetTrackingModeBody,
  SetMemberBody,
  UserId,
  type ErrorCode,
  type Health,
  type WebConfig,
  ClaimActionBody,
  ClaimWorkItemBody,
  CancelWorkItemBody,
  CreateWorkItemBody,
  RecordWorkItemBody,
  ReturnWorkItemBody,
  UpdateWorkItemBody,
  CreateWorkLabelBody,
  UpdateWorkLabelBody,
  WorkDependencyBody,
  WorkListQuery,
  WorkNextQuery,
  WorkReturnLimitBody,
  WorkVersionBody,
  LeadSettingsBody,
  LeadThreadListQuery,
  LeadTranscriptQuery,
  LeadThreadCreateBody,
  LeadThreadVisibilityBody,
  ThreadTitleArgs,
  PersonWorkCommentBody,
} from "@orchestra/orchestra-contract";
import { CreateSessionWorkItemBody, InboxUpdateQuery, LinkProjectSessionBody, ProjectMemoryQuery, SetProjectAgentBody } from "@orchestra/orchestra-contract";
import { AgentMemoryStore } from "./agent-memory.ts";
import { ProjectAgentStore } from "./project-agents.ts";
import {
  CanvasChoiceBody,
  CanvasLeadAskBody,
  CanvasProposalDecisionBody,
  CanvasPublishBody,
  CanvasStateBody,
  CanvasTrustBody,
  CompletedByAgentQuery,
  CreateCanvasBody,
  ProjectDefaultCanvasBody,
  UpdateCanvasBody,
  WorkHistoryQuery,
} from "@orchestra/orchestra-contract";
import { CanvasLead } from "./canvas-lead.ts";
import { CanvasStore } from "./canvases.ts";
import { CanvasMetrics } from "./canvas-metrics.ts";
import { isObjectId } from "@orchestra/entra";
import { UnavailableError } from "@orchestra/handoff/handoff.ts";
import type { z } from "zod";
import { AuthError, type Authenticator } from "./auth.ts";
import { OrchestraError, type Caller, type OrchestraStore } from "./store.ts";
import { DispatchStore } from "./dispatch.ts";
import { SandApiError, type SandApi } from "./sand.ts";
import { WorkStore } from "./work.ts";
import { SessionWorkStore } from "./session-work.ts";
import { addPersonWorkComment, listWorkCommentFeed } from "./work-comments.ts";
import { LeadStore } from "./lead.ts";
import type { SandRelayAuth } from "./auth.ts";
import { createRelayHandler } from "./mcp.ts";
import { listUpdates } from "./updates.ts";
import rootPackage from "../../../package.json" with { type: "json" };

/** The product version: the version in the root package.json, which a release tag v<version> names. */
export const VERSION: string = rootPackage.version;
/** The API version of Orchestra. It changes only with a breaking change of the HTTP API (README, "Compatibility"). */
export const API_VERSION = 1;
/** What this version needs from the other products (README, "Compatibility"). Orchestra does not call Agent Plane. */
export const REQUIRES = { sand: { version: ">=0.32.0", api: 1 } } as const;

export interface AppOptions {
  store: OrchestraStore;
  work?: WorkStore;
  dispatch?: DispatchStore;
  lead?: LeadStore;
  sand?: Pick<SandApi, "checkRepo" | "listRepositories"> | null;
  auth: Authenticator;
  /** The values of `GET /v1/config` for the web sign-in. */
  webConfig: WebConfig["auth"];
  sandWebConfig?: { apiUrl: string | null; webUrl: string | null; userScope: string | null };
  /** The folder of the built web app, or null for none. */
  webDir?: string | null;
  /** The answer of the readiness probe (`GET /ready`): the state of the handoff. */
  ready?: () => { ready: boolean; [key: string]: unknown };
  log?: (line: string) => void;
  /** A person's authenticated request: keeps the wake pings on (wake.ts). */
  onActivity?: (caller: Caller) => void;
  /** Before a person reads the Inbox, a project's work or its dispatches: reconcile on read (reconcile.ts). */
  beforeRead?: () => Promise<void>;
  /** The Sand relay sign-in of the agent tools (`/sand-relay/mcp`); null or absent: the endpoint is off (404). */
  relay?: { auth: SandRelayAuth; now?: () => Date } | null;
  /** The clock of the reads that depend on the time (`GET /v1/updates`); tests set it. */
  now?: () => Date;
  /** The team agents of projects (project-agents.ts); absent: a store with no Agent Plane (not connected). */
  projectAgents?: ProjectAgentStore;
}

class HttpError extends Error {
  constructor(readonly status: number, readonly code: ErrorCode, message: string) {
    super(message);
  }
}

/** The reads that reconcile first (orchestra-6.md section 9.3): the Inbox (needs-you), work items and dispatches. */
const RECONCILE_ON_READ = /^\/v1\/(needs-you$|projects\/[^/]+\/(work|dispatches)(\/|$))/;

const json = (body: unknown, status = 200) => Response.json(body, { status });
const fail = (status: number, code: ErrorCode, message: string) => json({ error: { code, message } }, status);

async function body<T extends z.ZodType>(request: Request, schema: T): Promise<z.infer<T>> {
  let value: unknown;
  try {
    const text = await request.text();
    value = text ? JSON.parse(text) : {};
  } catch {
    throw new HttpError(400, "invalid_input", "the body is not JSON");
  }
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw new HttpError(400, "invalid_input", parsed.error.issues.map((i) => i.message).join("; "));
  return parsed.data;
}

/** A member id of the path: an Entra object ID is kept in lower case, as the verifier gives it. */
function memberRef(value: string): string {
  if (!UserId.safeParse(value).success) throw new HttpError(400, "invalid_input", "the user id is not valid");
  return isObjectId(value) ? value.toLowerCase() : value;
}

type Handler = (request: Request, caller: Caller, params: string[]) => Promise<Response>;
interface Route {
  method: string;
  pattern: RegExp;
  handler: Handler;
}

const CONTENT_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".json": "application/json",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".webmanifest": "application/manifest+json",
};

export function createApp(options: AppOptions): (request: Request) => Promise<Response> {
  const { store, auth } = options;
  const log = options.log ?? (() => {});
  const work = options.work ?? new WorkStore(store.db);
  const dispatch = options.dispatch ?? new DispatchStore(store, work, null, { backend: "azure", harness: "omp" });
  const sessionWork = new SessionWorkStore(store.db, work);
  const memory = new AgentMemoryStore(store.db);
  const projectAgents = options.projectAgents ?? new ProjectAgentStore(store.db, null);
  const canvases = new CanvasStore(store.db);
  const canvasMetrics = new CanvasMetrics(store.db);
  const sand = options.sand ?? null;
  const leads = options.lead ?? new LeadStore(store, work, null, { backend: "azure", harness: "omp" });
  const canvasLead = new CanvasLead(store.db, canvases, leads);
  const P = "([^/]+)";
  const relay = options.relay
    ? createRelayHandler({ auth: options.relay.auth, db: store.db, work, lead: leads, canvasLead, version: VERSION, now: options.relay.now, log })
    : null;

  const routes: Route[] = [
    {
      method: "GET", pattern: /^\/v1\/me$/,
      handler: async (_r, caller) => {
        await store.ensureWorkspace(caller);
        return json({ id: caller.id, login: caller.login, tenant: caller.tenant });
      },
    },
    {
      method: "GET", pattern: /^\/v1\/needs-you$/,
      handler: async (_r, caller) => {
        const cards = [...await work.needsYou(caller), ...await dispatch.needsYou(caller), ...await leads.needsYou(caller)];
        cards.sort((a, b) => a.since.localeCompare(b.since) || a.projectId.localeCompare(b.projectId) || (a.itemId ?? "").localeCompare(b.itemId ?? ""));
        return json({ items: cards });
      },
    },
    {
      // The Updates of the Inbox (updates.ts): additive; an older web app does not call it.
      method: "GET", pattern: /^\/v1\/updates$/,
      handler: async (request, caller) => {
        const query = InboxUpdateQuery.safeParse(Object.fromEntries(new URL(request.url).searchParams));
        if (!query.success) throw new HttpError(400, "invalid_input", "limit must be an integer from 1 to 200");
        return json({ items: await listUpdates(store.db, caller, query.data.limit, options.now?.() ?? new Date()) });
      },
    },
    {
      method: "GET", pattern: new RegExp(`^/v1/projects/${P}/dispatches$`),
      handler: async (request, caller, [id]) => {
        const query = DispatchListQuery.safeParse(Object.fromEntries(new URL(request.url).searchParams));
        if (!query.success) throw new HttpError(400, "invalid_input", "state is not a dispatch state, detail is not 1, or limit is not an integer from 1 to 200");
        if (query.data.detail) {
          // The detail of the open and the recent dispatches (additive): an older server ignores `detail` and `limit`.
          if (query.data.state) throw new HttpError(400, "invalid_input", "state is not allowed with detail");
          return json({ items: await dispatch.listDetail(caller, id!, query.data.limit ?? DISPATCH_DETAIL_LIMIT) });
        }
        return json({ items: await dispatch.list(caller, id!, query.data.state) });
      },
    },
    {
      method: "GET", pattern: new RegExp(`^/v1/projects/${P}/work/${P}/dispatch$`),
      handler: async (_r, caller, [id, itemId]) => json(await dispatch.getForItem(caller, id!, itemId!)),
    },
    {
      method: "POST", pattern: new RegExp(`^/v1/projects/${P}/work/${P}/dispatch$`),
      handler: async (_r, caller, [id, itemId]) => json(await dispatch.start(caller, id!, itemId!), 201),
    },
    {
      method: "POST", pattern: new RegExp(`^/v1/projects/${P}/work/${P}/dispatch/submit$`),
      handler: async (request, caller, [id, itemId]) => {
        const input = await body(request, WorkVersionBody);
        return json(await dispatch.submitHeldForReview(caller, id!, itemId!, input.expectedVersion));
      },
    },
    {
      method: "POST", pattern: new RegExp(`^/v1/projects/${P}/work/${P}/dispatch/resume$`),
      handler: async (_r, caller, [id, itemId]) => json(await dispatch.resume(caller, id!, itemId!)),
    },
    {
      method: "POST", pattern: new RegExp(`^/v1/projects/${P}/work/${P}/dispatch/cancel$`),
      handler: async (_r, caller, [id, itemId]) => json(await dispatch.cancel(caller, id!, itemId!)),
    },
    {
      method: "GET", pattern: new RegExp(`^/v1/projects/${P}/settings/dispatch$`),
      handler: async (_r, caller, [id]) => json(await dispatch.getSettings(caller, id!)),
    },
    {
      method: "PUT", pattern: new RegExp(`^/v1/projects/${P}/settings/dispatch$`),
      handler: async (request, caller, [id]) => json(await dispatch.setSettings(caller, id!, await body(request, DispatchSettingsBody))),
    },
    {
      method: "POST", pattern: new RegExp(`^/v1/projects/${P}/sessions/work-item$`),
      handler: async (request, caller, [id]) => json(await work.createSessionItem(caller, id!, await body(request, CreateSessionWorkItemBody)), 201),
    },
    {
      method: "POST", pattern: new RegExp(`^/v1/projects/${P}/sessions/link$`),
      handler: async (request, caller, [id]) => json(await sessionWork.link(caller, id!, await body(request, LinkProjectSessionBody))),
    },
    {
      method: "GET", pattern: new RegExp(`^/v1/projects/${P}/sessions/links$`),
      handler: async (_r, caller, [id]) => json({ items: await sessionWork.linksForProject(caller, id!) }),
    },
    {
      method: "GET", pattern: new RegExp(`^/v1/projects/${P}/work/${P}/sessions$`),
      handler: async (_r, caller, [id, itemId]) => json({ items: await sessionWork.linksForItem(caller, id!, itemId!) }),
    },
    {
      method: "POST", pattern: new RegExp(`^/v1/projects/${P}/work/${P}/review$`),
      handler: async (request, caller, [id, itemId]) => {
        await work.inProject(id!, itemId!);
        const input = await body(request, WorkVersionBody);
        return json(await work.reviewLinkedSession(caller, itemId!, input.expectedVersion));
      },
    },
    {
      method: "GET", pattern: new RegExp(`^/v1/projects/${P}/lead$`),
      handler: async (_r, caller, [id]) => json(await leads.getLead(caller, id!)),
    },
    {
      method: "PUT", pattern: new RegExp(`^/v1/projects/${P}/lead/settings$`),
      handler: async (request, caller, [id]) => json(await leads.setSettings(caller, id!, await body(request, LeadSettingsBody))),
    },
    {
      method: "GET", pattern: new RegExp(`^/v1/projects/${P}/lead/threads$`),
      handler: async (request, caller, [id]) => {
        const query = LeadThreadListQuery.safeParse(Object.fromEntries(new URL(request.url).searchParams));
        if (!query.success) throw new HttpError(400, "invalid_input", "owner must be all or me");
        return json({ items: await leads.listThreads(caller, id!, query.data.owner) });
      },
    },
    {
      method: "POST", pattern: new RegExp(`^/v1/projects/${P}/lead/threads$`),
      handler: async (request, caller, [id]) => json(await leads.createThread(caller, id!, await body(request, LeadThreadCreateBody)), 201),
    },
    {
      method: "GET", pattern: new RegExp(`^/v1/lead/threads/${P}/transcript$`),
      handler: async (request, caller, [id]) => {
        const query = LeadTranscriptQuery.safeParse(Object.fromEntries(new URL(request.url).searchParams));
        if (!query.success) throw new HttpError(400, "invalid_input", "after must be a non-negative integer");
        return json(await leads.threadTranscript(caller, id!, query.data.after));
      },
    },
    {
      method: "GET", pattern: new RegExp(`^/v1/lead/threads/${P}$`),
      handler: async (_r, caller, [id]) => json(await leads.getThread(caller, id!)),
    },
    {
      method: "PATCH", pattern: new RegExp(`^/v1/lead/threads/${P}$`),
      handler: async (request, caller, [id]) => json(await leads.renameThread(caller, id!, await body(request, ThreadTitleArgs))),
    },
    {
      method: "PUT", pattern: new RegExp(`^/v1/lead/threads/${P}/visibility$`),
      handler: async (request, caller, [id]) => {
        const input = await body(request, LeadThreadVisibilityBody);
        return json(await leads.setThreadVisibility(caller, id!, input.visibility));
      },
    },
    {
      method: "GET", pattern: new RegExp(`^/v1/lead/delegations/${P}/transcript$`),
      handler: async (request, caller, [id]) => {
        const query = LeadTranscriptQuery.safeParse(Object.fromEntries(new URL(request.url).searchParams));
        if (!query.success) throw new HttpError(400, "invalid_input", "after must be a non-negative integer");
        return json(await leads.delegationTranscript(caller, id!, query.data.after));
      },
    },
    {
      method: "POST", pattern: new RegExp(`^/v1/lead/threads/${P}/archive$`),
      handler: async (_r, caller, [id]) => json(await leads.archiveThread(caller, id!)),
    },
    {
      method: "GET", pattern: new RegExp(`^/v1/lead/delegations/${P}$`),
      handler: async (_r, caller, [id]) => json(await leads.getDelegation(caller, id!)),
    },
    {
      method: "POST", pattern: new RegExp(`^/v1/lead/delegations/${P}/(approve|reject|stop)$`),
      handler: async (_r, caller, [id, action]) => json(action === "approve" ? await leads.approve(caller, id!) : action === "reject" ? await leads.reject(caller, id!) : await leads.stop(caller, id!)),
    },
    // The team agent of the project (project-agents.ts).
    {
      method: "GET", pattern: new RegExp(`^/v1/projects/${P}/agent$`),
      handler: async (_r, caller, [id]) => json(await projectAgents.get(caller, id!)),
    },
    {
      method: "PUT", pattern: new RegExp(`^/v1/projects/${P}/agent$`),
      handler: async (request, caller, [id]) => json(await projectAgents.set(caller, id!, (await body(request, SetProjectAgentBody)).agentId)),
    },
    {
      method: "DELETE", pattern: new RegExp(`^/v1/projects/${P}/agent$`),
      handler: async (_r, caller, [id]) => json(await projectAgents.remove(caller, id!)),
    },
    {
      method: "GET", pattern: new RegExp(`^/v1/projects/${P}/memory$`),
      handler: async (request, caller, [id]) => {
        const query = ProjectMemoryQuery.safeParse(Object.fromEntries(new URL(request.url).searchParams));
        if (!query.success) throw new HttpError(400, "invalid_input", "limit must be 1 to 100, and before an entry id");
        return json(await memory.list(caller, id!, query.data));
      },
    },
    // Overview canvases (canvases.ts). The specific paths come before `canvases/{cid}`.
    {
      method: "GET", pattern: new RegExp(`^/v1/projects/${P}/canvases$`),
      handler: async (_r, caller, [id]) => json(await canvases.list(caller, id!)),
    },
    {
      method: "POST", pattern: new RegExp(`^/v1/projects/${P}/canvases$`),
      handler: async (request, caller, [id]) => {
        const input = await body(request, CreateCanvasBody);
        const { canvas, created } = await canvases.create(caller, id!, input);
        return json(canvas, created ? 201 : 200);
      },
    },
    {
      method: "PUT", pattern: new RegExp(`^/v1/projects/${P}/canvases/choice$`),
      handler: async (request, caller, [id]) => json(await canvases.setChoice(caller, id!, await body(request, CanvasChoiceBody))),
    },
    {
      method: "PUT", pattern: new RegExp(`^/v1/projects/${P}/canvases/project-default$`),
      handler: async (request, caller, [id]) => json(await canvases.setProjectDefault(caller, id!, (await body(request, ProjectDefaultCanvasBody)).templateId)),
    },
    {
      method: "GET", pattern: new RegExp(`^/v1/projects/${P}/canvases/${P}/versions$`),
      handler: async (_r, caller, [id, cid]) => json(await canvases.versions(caller, id!, cid!)),
    },
    {
      method: "GET", pattern: new RegExp(`^/v1/projects/${P}/canvases/${P}/versions/([0-9]{1,9})$`),
      handler: async (_r, caller, [id, cid, version]) => json(await canvases.version(caller, id!, cid!, Number(version))),
    },
    {
      method: "POST", pattern: new RegExp(`^/v1/projects/${P}/canvases/${P}/publish$`),
      handler: async (request, caller, [id, cid]) => json(await canvases.publish(caller, id!, cid!, (await body(request, CanvasPublishBody)).templateId), 201),
    },
    {
      method: "POST", pattern: new RegExp(`^/v1/projects/${P}/canvases/${P}/trust$`),
      handler: async (request, caller, [id, cid]) => json(await canvases.trust(caller, id!, cid!, (await body(request, CanvasTrustBody)).version)),
    },
    // Edit a canvas with the lead (canvas-lead.ts): ask, the proposals of the lead, and the decision of the person.
    {
      method: "POST", pattern: new RegExp(`^/v1/projects/${P}/canvases/${P}/lead$`),
      handler: async (request, caller, [id, cid]) => {
        const result = await canvasLead.ask(caller, id!, cid!, await body(request, CanvasLeadAskBody));
        return json(result, result.created ? 201 : 200);
      },
    },
    {
      method: "GET", pattern: new RegExp(`^/v1/projects/${P}/canvases/${P}/proposals$`),
      handler: async (_r, caller, [id, cid]) => json(await canvasLead.proposals(caller, id!, cid!)),
    },
    {
      method: "POST", pattern: new RegExp(`^/v1/projects/${P}/canvases/${P}/proposals/${P}/decision$`),
      handler: async (request, caller, [id, cid, pid]) =>
        json(await canvases.decide(caller, id!, cid!, pid!, (await body(request, CanvasProposalDecisionBody)).decision)),
    },
    {
      method: "GET", pattern: new RegExp(`^/v1/projects/${P}/canvases/${P}/state$`),
      handler: async (_r, caller, [id, cid]) => json(await canvases.state(caller, id!, cid!)),
    },
    {
      method: "PUT", pattern: new RegExp(`^/v1/projects/${P}/canvases/${P}/state/${P}$`),
      handler: async (request, caller, [id, cid, key]) => {
        await canvases.saveState(caller, id!, cid!, key!, (await body(request, CanvasStateBody)).value);
        return new Response(null, { status: 204 });
      },
    },
    {
      method: "GET", pattern: new RegExp(`^/v1/projects/${P}/canvases/${P}$`),
      handler: async (_r, caller, [id, cid]) => json(await canvases.get(caller, id!, cid!)),
    },
    {
      method: "PUT", pattern: new RegExp(`^/v1/projects/${P}/canvases/${P}$`),
      handler: async (request, caller, [id, cid]) => json(await canvases.update(caller, id!, cid!, await body(request, UpdateCanvasBody))),
    },
    {
      method: "DELETE", pattern: new RegExp(`^/v1/projects/${P}/canvases/${P}$`),
      handler: async (_r, caller, [id, cid]) => {
        await canvases.remove(caller, id!, cid!);
        return new Response(null, { status: 204 });
      },
    },
    {
      method: "GET", pattern: new RegExp(`^/v1/projects/${P}/work-history$`),
      handler: async (request, caller, [id]) => {
        const query = WorkHistoryQuery.safeParse(Object.fromEntries(new URL(request.url).searchParams));
        if (!query.success) throw new HttpError(400, "invalid_input", "days must be 1 to 182");
        return json(await canvasMetrics.workHistory(caller, id!, query.data.days));
      },
    },
    {
      method: "GET", pattern: new RegExp(`^/v1/projects/${P}/metrics/completed-by-agent$`),
      handler: async (request, caller, [id]) => {
        const query = CompletedByAgentQuery.safeParse(Object.fromEntries(new URL(request.url).searchParams));
        if (!query.success) throw new HttpError(400, "invalid_input", "days must be 1 to 182, and bucket day or week");
        return json(await canvasMetrics.completedByAgent(caller, id!, query.data.days, query.data.bucket));
      },
    },
    {
      method: "GET", pattern: new RegExp(`^/v1/projects/${P}/labels$`),
      handler: async (_request, caller, [id]) => json({ items: await work.listLabels(caller, id!) }),
    },
    {
      method: "POST", pattern: new RegExp(`^/v1/projects/${P}/labels$`),
      handler: async (request, caller, [id]) => json(await work.createLabel(caller, id!, await body(request, CreateWorkLabelBody)), 201),
    },
    {
      method: "PATCH", pattern: new RegExp(`^/v1/projects/${P}/labels/${P}$`),
      handler: async (request, caller, [id, labelId]) => json(await work.updateLabel(caller, id!, labelId!, await body(request, UpdateWorkLabelBody))),
    },
    {
      method: "DELETE", pattern: new RegExp(`^/v1/projects/${P}/labels/${P}$`),
      handler: async (_request, caller, [id, labelId]) => {
        await work.deleteLabel(caller, id!, labelId!);
        return new Response(null, { status: 204 });
      },
    },
    {
      method: "GET", pattern: new RegExp(`^/v1/projects/${P}/work/${P}/comments$`),
      handler: async (_request, caller, [id, itemId]) => json(await listWorkCommentFeed(store.db, caller, id!, itemId!)),
    },
    {
      method: "POST", pattern: new RegExp(`^/v1/projects/${P}/work/${P}/comments$`),
      handler: async (request, caller, [id, itemId]) => json(await addPersonWorkComment(store.db, caller, id!, itemId!, await body(request, PersonWorkCommentBody)), 201),
    },
    {
      method: "GET", pattern: new RegExp(`^/v1/projects/${P}/work$`),
      handler: async (request, caller, [id]) => {
        const query = WorkListQuery.safeParse(Object.fromEntries(new URL(request.url).searchParams));
        if (!query.success) throw new HttpError(400, "invalid_input", "state is not a work item state");
        return json({ items: await work.list(caller, id!, query.data.state) });
      },
    },
    {
      method: "POST", pattern: new RegExp(`^/v1/projects/${P}/work$`),
      handler: async (request, caller, [id]) => json(await work.create(caller, id!, await body(request, CreateWorkItemBody)), 201),
    },
    {
      method: "GET", pattern: new RegExp(`^/v1/projects/${P}/work/${P}$`),
      handler: async (_r, caller, [id, itemId]) => json(await work.get(caller, id!, itemId!)),
    },
    {
      method: "PATCH", pattern: new RegExp(`^/v1/projects/${P}/work/${P}$`),
      handler: async (request, caller, [id, itemId]) => (await work.inProject(id!, itemId!), json(await work.update(caller, itemId!, await body(request, UpdateWorkItemBody)))),
    },
    {
      method: "POST", pattern: new RegExp(`^/v1/projects/${P}/work/${P}/promote$`),
      handler: async (request, caller, [id, itemId]) => (await work.inProject(id!, itemId!), json(await work.promote(caller, itemId!, (await body(request, WorkVersionBody)).expectedVersion, "person_promoted"))),
    },
    {
      method: "POST", pattern: new RegExp(`^/v1/projects/${P}/work/${P}/cancel$`),
      handler: async (request, caller, [id, itemId]) => {
        await work.inProject(id!, itemId!);
        const input = await body(request, CancelWorkItemBody);
        const item = await work.cancel(caller, itemId!, input.expectedVersion, input.reason);
        await dispatch.workItemCancelled(item.id);
        return json(item);
      },
    },
    {
      method: "POST", pattern: new RegExp(`^/v1/projects/${P}/work/${P}/complete$`),
      handler: async (request, caller, [id, itemId]) => (await work.inProject(id!, itemId!), json(await work.complete(caller, itemId!, (await body(request, WorkVersionBody)).expectedVersion))),
    },
    {
      method: "POST", pattern: new RegExp(`^/v1/projects/${P}/work/${P}/record$`),
      handler: async (request, caller, [id, itemId]) => (await work.inProject(id!, itemId!), json(await work.record(caller, itemId!, await body(request, RecordWorkItemBody)))),
    },
    {
      method: "POST", pattern: new RegExp(`^/v1/projects/${P}/work/${P}/return$`),
      handler: async (request, caller, [id, itemId]) => (await work.inProject(id!, itemId!), json(await work.returnItem(caller, itemId!, await body(request, ReturnWorkItemBody)))),
    },
    {
      method: "POST", pattern: new RegExp(`^/v1/projects/${P}/work/${P}/dependencies$`),
      handler: async (request, caller, [id, itemId]) => {
        await work.inProject(id!, itemId!);
        const input = await body(request, WorkDependencyBody);
        return json(await work.addDependency(caller, itemId!, input.dependsOnId));
      },
    },
    {
      method: "DELETE", pattern: new RegExp(`^/v1/projects/${P}/work/${P}/dependencies/${P}$`),
      handler: async (_r, caller, [id, itemId, dependencyId]) => (await work.inProject(id!, itemId!), json(await work.removeDependency(caller, itemId!, dependencyId!))),
    },
    {
      method: "POST", pattern: new RegExp(`^/v1/projects/${P}/work/${P}/claim$`),
      handler: async (request, caller, [id, itemId]) => (await work.inProject(id!, itemId!), json(await work.claim(caller, itemId!, await body(request, ClaimWorkItemBody)))),
    },
    {
      method: "POST", pattern: new RegExp(`^/v1/projects/${P}/work/${P}/claim/renew$`),
      handler: async (request, caller, [id, itemId]) => (await work.inProject(id!, itemId!), json(await work.renew(caller, itemId!, await body(request, ClaimActionBody)))),
    },
    {
      method: "POST", pattern: new RegExp(`^/v1/projects/${P}/work/${P}/claim/release$`),
      handler: async (request, caller, [id, itemId]) => (await work.inProject(id!, itemId!), json(await work.release(caller, itemId!, await body(request, ClaimActionBody)))),
    },
    {
      method: "POST", pattern: new RegExp(`^/v1/projects/${P}/work/${P}/submit$`),
      handler: async (request, caller, [id, itemId]) => (await work.inProject(id!, itemId!), json(await work.submit(caller, itemId!, await body(request, ClaimActionBody)))),
    },
    {
      method: "GET", pattern: new RegExp(`^/v1/projects/${P}/queue/next$`),
      handler: async (request, caller, [id]) => {
        const query = WorkNextQuery.safeParse(Object.fromEntries(new URL(request.url).searchParams));
        if (!query.success) throw new HttpError(400, "invalid_input", "count must be between 1 and 100");
        return json({ items: await work.next(caller, id!, query.data.count) });
      },
    },
    {
      method: "GET", pattern: new RegExp(`^/v1/projects/${P}/settings/work-return-limit$`),
      handler: async (_r, caller, [id]) => json(await work.getReturnLimit(caller, id!)),
    },
    {
      method: "PUT", pattern: new RegExp(`^/v1/projects/${P}/settings/work-return-limit$`),
      handler: async (request, caller, [id]) => {
        const input = await body(request, WorkReturnLimitBody);
        return json(await work.setReturnLimit(caller, id!, input.workReturnLimit));
      },
    },
    {
      method: "PUT", pattern: new RegExp(`^/v1/projects/${P}/settings/tracking-mode$`),
      handler: async (request, caller, [id]) => {
        const input = await body(request, SetTrackingModeBody);
        return json(await store.setTrackingMode(caller, id!, input.trackingMode));
      },
    },
    {
      method: "GET", pattern: /^\/v1\/me\/preferences$/,
      handler: async (_r, caller) => json(await store.getPreferences(caller)),
    },
    {
      method: "PUT", pattern: /^\/v1\/me\/preferences$/,
      handler: async (request, caller) => json(await store.setPreferences(caller, await body(request, SetPreferencesBody))),
    },
    {
      method: "GET", pattern: /^\/v1\/projects$/,
      handler: async (request, caller) => {
        const query = ProjectListQuery.safeParse(Object.fromEntries(new URL(request.url).searchParams));
        if (!query.success) throw new HttpError(400, "invalid_input", "state must be active, archived or all");
        return json({ items: await store.listProjects(caller, query.data.state) });
      },
    },
    {
      method: "POST", pattern: /^\/v1\/projects$/,
      handler: async (request, caller) => {
        const input = await body(request, CreateProjectBody);
        const { project, created } = await store.createProject(caller, input);
        return json(project, created ? 201 : 200);
      },
    },
    {
      method: "GET", pattern: new RegExp(`^/v1/projects/${P}$`),
      handler: async (_r, caller, [id]) => json(await store.getProject(caller, id!)),
    },
    {
      method: "PATCH", pattern: new RegExp(`^/v1/projects/${P}$`),
      handler: async (request, caller, [id]) => json(await store.renameProject(caller, id!, (await body(request, RenameProjectBody)).name)),
    },
    {
      method: "POST", pattern: new RegExp(`^/v1/projects/${P}/archive$`),
      handler: async (request, caller, [id]) =>
        json(await store.archiveProject(caller, id!, (await body(request, ArchiveProjectBody)).reason)),
    },
    {
      method: "GET", pattern: new RegExp(`^/v1/projects/${P}/repos/available$`),
      handler: async (_request, caller, [id]) => {
        const boundKeys = await store.projectRepoKeysForOwner(caller, id!);
        if (!sand?.listRepositories) throw new OrchestraError("unavailable", "Repository discovery requires a configured Sand connection.");
        try {
          const answer = await sand.listRepositories(caller.id);
          const bound = new Set(boundKeys.map((key) => key.toLowerCase()));
          return json({
            login: answer.login,
            host: answer.host,
            repositories: answer.repositories.map((repo) => ({
              key: repo.fullName,
              private: repo.private,
              pushedAt: repo.pushedAt,
              bound: bound.has(repo.fullName.toLowerCase()),
            })),
          });
        } catch (error) {
          if (error instanceof SandApiError && error.status === 403) {
            throw new OrchestraError("forbidden", "Grant Orchestra access in Sand before listing repositories.");
          }
          throw new OrchestraError("host_unavailable", "Sand could not list repositories because the Git host is unavailable.");
        }
      },
    },
    {
      method: "GET", pattern: new RegExp(`^/v1/projects/${P}/repos$`),
      handler: async (_r, caller, [id]) => json({ items: await store.listProjectRepos(caller, id!) }),
    },
    {
      method: "POST", pattern: new RegExp(`^/v1/projects/${P}/repos$`),
      handler: async (request, caller, [id]) => {
        const input = await body(request, AddProjectRepoBody);
        const checkRepo = sand ? async (repo: string) => {
          try {
            return await sand.checkRepo(caller.id, repo);
          } catch (error) {
            if (error instanceof SandApiError && error.status === 403) {
              throw new OrchestraError("forbidden", "Grant Orchestra access in Sand before adding repositories.");
            }
            throw new OrchestraError("host_unavailable", "Sand could not check this repository because the Git host is unavailable.");
          }
        } : undefined;
        return json(await store.addProjectRepo(caller, id!, input, checkRepo), 201);
      },
    },
    {
      method: "DELETE", pattern: new RegExp(`^/v1/projects/${P}/repos/(.+)$`),
      handler: async (_r, caller, [id, repo]) => {
        await store.removeProjectRepo(caller, id!, repo!);
        return new Response(null, { status: 204 });
      },
    },
    {
      method: "GET", pattern: new RegExp(`^/v1/projects/${P}/members$`),
      handler: async (_r, caller, [id]) => json({ items: await store.listMembers(caller, id!) }),
    },
    {
      method: "PUT", pattern: new RegExp(`^/v1/projects/${P}/members/${P}$`),
      handler: async (request, caller, [id, ref]) => {
        const { role } = await body(request, SetMemberBody);
        // resolveUser checks the owner right before it looks up a login.
        const userId = await store.resolveUser(caller, id!, memberRef(ref!));
        return json(await store.setMember(caller, id!, userId, role));
      },
    },
    {
      method: "DELETE", pattern: new RegExp(`^/v1/projects/${P}/members/${P}$`),
      handler: async (_r, caller, [id, ref]) => {
        await store.removeMember(caller, id!, memberRef(ref!));
        return new Response(null, { status: 204 });
      },
    },
  ];

  async function serveWeb(path: string): Promise<Response> {
    const dir = options.webDir;
    if (!dir) return fail(404, "not_found", "this service has no web app");
    const root = resolve(dir);
    const relativePath = normalize(decodeURIComponent(path.slice("/app/".length)) || "index.html");
    const file = resolve(join(root, relativePath));
    if (file !== root && !file.startsWith(root + sep)) return fail(404, "not_found", "not found");
    // An address of the app (a route of the page) or a folder gives index.html.
    const isFile = await stat(file).then((s) => s.isFile(), () => false);
    const target = Bun.file(isFile ? file : join(root, "index.html"));
    if (!(await target.exists())) return fail(404, "not_found", "the web app is not built");
    const ext = target.name?.slice(target.name.lastIndexOf(".")) ?? "";
    const headers: Record<string, string> = {
      "content-type": CONTENT_TYPES[ext] ?? "application/octet-stream",
      "x-content-type-options": "nosniff",
      "referrer-policy": "no-referrer",
      "cache-control": ext === ".html" || ext === ".webmanifest" ? "no-cache" : "public, max-age=31536000, immutable",
    };
    if (ext === ".html") headers["x-frame-options"] = "DENY";
    return new Response(target, { headers });
  }

  return async function handle(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname;
    try {
      if (path === "/healthz" && request.method === "GET") {
        const ok = await store.ping();
        const health: Health = { ok, db: ok ? "ok" : "error", version: VERSION };
        return json(health, ok ? 200 : 503);
      }
      if (path === "/v1/version" && request.method === "GET") {
        return json({ version: VERSION, api: API_VERSION, requires: REQUIRES });
      }
      if (path === "/ready" && request.method === "GET") {
        const status = options.ready?.() ?? { ready: true };
        return json(status, status.ready ? 200 : 503);
      }
      if (path === "/v1/config" && request.method === "GET") {
        const config: WebConfig = {
          version: VERSION,
          auth: options.webConfig,
          ...(options.sandWebConfig ? { sand: options.sandWebConfig } : {}),
        };
        return json(config);
      }
      // Agent tools: Sand's relay token, not a person token; before the person sign-in.
      if (path === "/sand-relay/mcp") return relay ? await relay(request) : fail(404, "not_found", "no such route");
      if (request.method === "GET" && (path === "/" || path === "/app")) return Response.redirect(new URL("/app/", url).toString(), 302);
      if (request.method === "GET" && path.startsWith("/app/")) return serveWeb(path);

      const matches = routes.filter((route) => route.pattern.test(path));
      if (matches.length === 0) return fail(404, "not_found", "no such route");
      const route = matches.find((r) => r.method === request.method);
      if (!route) return fail(405, "invalid_input", "the method is not allowed here");

      const header = request.headers.get("authorization") ?? "";
      if (!header.toLowerCase().startsWith("bearer ")) return fail(401, "unauthorized", "sign in: send an Authorization: Bearer token");
      let caller: Caller;
      try {
        caller = await auth.authenticate(header.slice(7).trim());
      } catch (error) {
        return fail(401, "unauthorized", error instanceof AuthError ? error.message : "the token is not valid");
      }
      await store.touchUser(caller);
      options.onActivity?.(caller);
      if (request.method === "GET" && RECONCILE_ON_READ.test(path)) await options.beforeRead?.().catch(() => undefined);
      const params = route.pattern.exec(path)!.slice(1).map((p) => decodeURIComponent(p));
      return await route.handler(request, caller, params);
    } catch (error) {
      if (error instanceof OrchestraError) return fail(error.status, error.code, error.message);
      if (error instanceof HttpError) return fail(error.status, error.code, error.message);
      if (error instanceof UnavailableError) {
        // For example a write while the writer role moves to a new revision. The client tries again.
        const response = fail(503, "unavailable", error.message);
        response.headers.set("retry-after", String(error.retryAfterSeconds));
        return response;
      }
      log(`error: ${request.method} ${path}: ${error instanceof Error ? error.stack ?? error.message : String(error)}`);
      return fail(500, "internal", "the service has an internal error");
    }
  };
}
