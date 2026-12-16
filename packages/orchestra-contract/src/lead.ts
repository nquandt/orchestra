import { z } from "zod";
import { OpenSandRequest, SessionPullRequest } from "./dispatch.ts";

const Id = z.string().trim().min(1).max(128);
const Prompt = z.string().trim().min(1).max(16 * 1024);

export const LeadOwnerKind = z.enum(["person", "project"]);
export type LeadOwnerKind = z.infer<typeof LeadOwnerKind>;

export const Lead = z.object({
  id: Id,
  projectId: Id,
  ownerKind: LeadOwnerKind,
  ownerUserId: Id,
  model: z.string().nullable(),
  autoStart: z.boolean(),
  maxLivePerThread: z.number().int().positive(),
  maxLive: z.number().int().positive(),
  dailyLimit: z.number().int().positive(),
  /** Project defaults are missing on older servers. */
  defaultKind: z.enum(["quick", "work"]).nullable().optional(),
  defaultThinking: z.string().nullable().optional(),
  instructions: z.string().optional(),
  projectSettingsVersion: z.number().int().positive().optional(),
  version: z.number().int().positive(),
});
export type Lead = z.infer<typeof Lead>;

export const LEAD_THREAD_STATES = ["starting", "open", "archived"] as const;
export const LeadThreadState = z.enum(LEAD_THREAD_STATES);
export type LeadThreadState = z.infer<typeof LeadThreadState>;
export const LEAD_THREAD_VISIBILITIES = ["private", "project"] as const;
export const LeadThreadVisibility = z.enum(LEAD_THREAD_VISIBILITIES);
export type LeadThreadVisibility = z.infer<typeof LeadThreadVisibility>;
/**
 * The kind of a thread. `quick`: a short thread with the project lead, with no work item (the lead creates work items
 * with its tools when the person asks). `work`: bound to one work item; the lead session is the session of that item.
 * Threads made before kinds existed are `work` threads (they have a work item).
 */
export const LEAD_THREAD_KINDS = ["quick", "work"] as const;
export const LeadThreadKind = z.enum(LEAD_THREAD_KINDS);
export type LeadThreadKind = z.infer<typeof LeadThreadKind>;

export const LEAD_DELEGATION_STATES = ["proposed", "approved", "rejected", "running", "ended", "failed", "cancelled"] as const;
export const LeadDelegationState = z.enum(LEAD_DELEGATION_STATES);
export type LeadDelegationState = z.infer<typeof LeadDelegationState>;

export const LeadReportMode = z.enum(["reply", "notify", "none"]);
export type LeadReportMode = z.infer<typeof LeadReportMode>;
export const LeadRollupState = z.enum(["pending", "sent", "skipped"]);
export type LeadRollupState = z.infer<typeof LeadRollupState>;

export const LeadDelegation = z.object({
  id: Id,
  threadId: Id,
  title: z.string(),
  workItemId: Id,
  model: z.string().nullable(),
  reportMode: LeadReportMode,
  state: LeadDelegationState,
  childSessionId: Id.nullable(),
  resultState: z.string().nullable(),
  resultSummary: z.string().nullable(),
  rollupState: LeadRollupState.nullable(),
  createdAt: z.string().datetime(),
  startedAt: z.string().datetime().nullable(),
  endedAt: z.string().datetime().nullable(),
  /** The open requests of the child session (a running delegation only). */
  openRequests: z.array(OpenSandRequest),
  /** The pull requests that the child session opened, oldest first (Sand: the release after 0.35.0; else empty). */
  pullRequests: z.array(SessionPullRequest).default([]),
});
export type LeadDelegation = z.infer<typeof LeadDelegation>;

export const LeadThread = z.object({
  id: Id,
  leadId: Id,
  projectId: Id,
  ownerUserId: Id,
  ownerName: z.string(),
  title: z.string(),
  sessionId: Id.nullable(),
  sandboxName: z.string().nullable(),
  kind: LeadThreadKind,
  /** The work item of a `work` thread; null for a `quick` thread. */
  workItemId: Id.nullable(),
  /** The configured thinking level, only when Sand reports `config.thinking`. */
  thinking: z.string().optional(),
  state: LeadThreadState,
  visibility: LeadThreadVisibility,
  createdAt: z.string().datetime(),
  lastActivityAt: z.string().datetime(),
  children: z.array(LeadDelegation),
  /** The open requests of the lead session (an open thread only). */
  openRequests: z.array(OpenSandRequest),
  /**
   * The Sand prompt ID of the lead's role prompt (the first prompt of its session); null until the session starts.
   * A client shows `initialPrompt` in its place (`leadPromptText`). Missing: an older server.
   */
  firstPromptId: z.string().nullable().optional(),
  /** The person's own request that started the thread (redacted as the transcript). Missing: an older server. */
  initialPrompt: z.string().optional(),
});
export type LeadThread = z.infer<typeof LeadThread>;

export const LEAD_TRANSCRIPT_PAGE_SIZE = 100;

export const LeadThreadListQuery = z.object({ owner: z.enum(["all", "me"]).default("all") });
export type LeadThreadListQuery = z.infer<typeof LeadThreadListQuery>;
export const LeadThreadVisibilityBody = z.strictObject({ visibility: LeadThreadVisibility });
export type LeadThreadVisibilityBody = z.infer<typeof LeadThreadVisibilityBody>;

export const LeadTranscriptItem = z.discriminatedUnion("kind", [
  z.strictObject({ seq: z.number().int().positive(), id: Id, kind: z.literal("user"), text: z.string() }),
  z.strictObject({ seq: z.number().int().positive(), id: Id, kind: z.literal("assistant"), text: z.string() }),
  z.strictObject({ seq: z.number().int().positive(), id: Id, kind: z.literal("tool"), toolName: z.string(), summary: z.string() }),
]);
export type LeadTranscriptItem = z.infer<typeof LeadTranscriptItem>;

export const LeadTranscript = z.object({ items: z.array(LeadTranscriptItem), nextAfter: z.number().int().nonnegative(), hasMore: z.boolean() });
export type LeadTranscript = z.infer<typeof LeadTranscript>;
export const LeadTranscriptQuery = z.object({ after: z.coerce.number().int().min(0).default(0) });
export type LeadTranscriptQuery = z.infer<typeof LeadTranscriptQuery>;

export const LeadDelegationDetail = LeadDelegation.extend({ prompt: z.string() });
export type LeadDelegationDetail = z.infer<typeof LeadDelegationDetail>;

/**
 * A new thread. With `workItemId` it binds a work thread to that item. `kind: work` without an item creates one from
 * the first prompt line. With no `kind`, legacy behavior is preserved: an item means work, otherwise quick.
 */
export const LeadThreadCreateBody = z.strictObject({
  clientThreadId: z.string().trim().min(1).max(128),
  title: z.string().trim().min(1).max(200).optional(),
  workItemId: Id.optional(),
  kind: LeadThreadKind.optional(),
  thinking: z.string().trim().min(1).max(128).optional(),
  prompt: Prompt,
}).refine((body) => body.kind !== "quick" || body.workItemId === undefined, {
  message: "a quick thread cannot have a work item",
  path: ["workItemId"],
});
export type LeadThreadCreateBody = z.infer<typeof LeadThreadCreateBody>;
export const LeadSettingsBody = z.strictObject({
  autoStart: z.boolean(),
  model: z.string().trim().min(1).max(128).nullable(),
  defaultKind: LeadThreadKind.nullable().optional(),
  defaultThinking: z.string().trim().min(1).max(128).nullable().optional(),
  instructions: z.string().max(4000).optional(),
  expectedLeadVersion: z.number().int().positive().optional(),
  expectedVersion: z.number().int().positive(),
});
export type LeadSettingsBody = z.infer<typeof LeadSettingsBody>;

export const LeadDelegateArgs = z.strictObject({
  title: z.string().trim().min(1).max(200),
  prompt: Prompt,
  workItemId: Id.optional(),
  model: z.string().trim().min(1).max(128).optional(),
  report: LeadReportMode.default("reply"),
});
export type LeadDelegateArgs = z.infer<typeof LeadDelegateArgs>;

export const LeadSteerArgs = z.strictObject({ delegationId: Id, text: Prompt });
export type LeadSteerArgs = z.infer<typeof LeadSteerArgs>;

export const ThreadTitleArgs = z.strictObject({ title: z.string().trim().min(1).max(200) });
export type ThreadTitleArgs = z.infer<typeof ThreadTitleArgs>;
