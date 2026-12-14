import { z } from "zod";

export const DISPATCH_STATES = ["requested", "active", "retry_wait", "held", "settled"] as const;
export const DispatchState = z.enum(DISPATCH_STATES);
export type DispatchState = z.infer<typeof DispatchState>;

export const DispatchRun = z.object({
  try: z.number().int().positive(),
  sessionId: z.string(),
  startedAt: z.string().datetime(),
  endedAt: z.string().datetime().nullable(),
  endCode: z.string().nullable(),
});
export type DispatchRun = z.infer<typeof DispatchRun>;

export const Dispatch = z.object({
  id: z.string(),
  projectId: z.string(),
  itemId: z.string(),
  title: z.string(),
  state: DispatchState,
  result: z.string().nullable(),
  tries: z.number().int().nonnegative(),
  nextAt: z.string().datetime().nullable(),
  sessionId: z.string().nullable(),
  promptId: z.string().nullable(),
  requestedBy: z.string(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
  version: z.number().int().positive(),
});
export type Dispatch = z.infer<typeof Dispatch>;

/**
 * An open request of the agent in a Sand session (Sand 0.33.0 or later): a question, a choice, a plan or a permission
 * that waits for the person. Orchestra knows the id and the kind from the Sand event feed, never the text: the person
 * answers in Sand. `escalated`: Sand gave the request to the person. `parked`: the owner parked the session while it waits.
 */
export const OpenSandRequest = z.object({
  requestId: z.string(),
  kind: z.string(),
  openedAt: z.string().datetime(),
  escalated: z.boolean(),
  parked: z.boolean(),
});
export type OpenSandRequest = z.infer<typeof OpenSandRequest>;

/**
 * A pull request that a Sand session opened (Sand: the release after 0.35.0). Sand records it from the answer of the Git
 * host to a create tool call through its relay, never from the text of the agent. Orchestra keeps it from the event
 * feed (`include=pull_requests`) and from the session snapshot. `url` is always `https:`. `repository`: a repository key
 * (`owner/name` or `dev.azure.com/<org>/<project>/<repo>`). `head`, `base` and `draft` are null when Sand does not know.
 */
export const SessionPullRequest = z.object({
  url: z.string(),
  repository: z.string(),
  number: z.number().int().positive(),
  head: z.string().nullable(),
  base: z.string().nullable(),
  draft: z.boolean().nullable(),
});
export type SessionPullRequest = z.infer<typeof SessionPullRequest>;

/**
 * `pullRequests`: the pull requests of the sessions of all the tries, oldest first. Empty when Sand does not report
 * them (Sand 0.35.0 and older) or when no session opened one.
 */
export const DispatchDetail = Dispatch.extend({
  runs: z.array(DispatchRun),
  openRequests: z.array(OpenSandRequest),
  pullRequests: z.array(SessionPullRequest).default([]),
});
export type DispatchDetail = z.infer<typeof DispatchDetail>;
export const DispatchList = z.object({ items: z.array(Dispatch) });
export type DispatchList = z.infer<typeof DispatchList>;
export const DispatchItemResult = DispatchDetail.nullable();
export type DispatchItemResult = z.infer<typeof DispatchItemResult>;

export const DispatchSettings = z.object({
  pickup: z.literal("manual"),
  cap: z.number().int().min(1).max(10),
  retryLimit: z.number().int().min(0).max(10),
  backoffStartMs: z.number().int().min(30_000).max(3_600_000),
  startLimitMs: z.number().int().min(30_000).max(600_000),
  version: z.number().int().nonnegative(),
});
export type DispatchSettings = z.infer<typeof DispatchSettings>;

export const DispatchSettingsBody = z.strictObject({
  pickup: z.enum(["auto", "manual"]),
  cap: z.number().int().min(1).max(10),
  retryLimit: z.number().int().min(0).max(10),
  backoffStartMs: z.number().int().min(30_000).max(3_600_000),
  startLimitMs: z.number().int().min(30_000).max(600_000),
  expectedVersion: z.number().int().nonnegative(),
});
export type DispatchSettingsBody = z.infer<typeof DispatchSettingsBody>;

export const DispatchListQuery = z.object({ state: DispatchState.optional() });
export type DispatchListQuery = z.infer<typeof DispatchListQuery>;

export const DispatchActionBody = z.strictObject({});
export type DispatchActionBody = z.infer<typeof DispatchActionBody>;
