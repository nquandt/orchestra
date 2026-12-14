import { z } from "zod";

export const WORK_STATES = ["proposed", "ready", "in_work", "in_review", "done", "cancelled"] as const;
export const WorkState = z.enum(WORK_STATES);
export type WorkState = z.infer<typeof WorkState>;

export const WorkItem = z.object({
  id: z.string(),
  projectId: z.string(),
  title: z.string(),
  description: z.string(),
  state: WorkState,
  priority: z.number().int(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
  version: z.number().int().positive(),
  claimHolder: z.string().nullable(),
  claimNumber: z.number().int().nonnegative(),
  claimUntil: z.string().datetime().nullable(),
  returns: z.number().int().nonnegative(),
  parkedReason: z.string().nullable(),
  cause: z.string(),
  clientItemId: z.string(),
  dependencyCount: z.number().int().nonnegative(),
});
export type WorkItem = z.infer<typeof WorkItem>;

export const WorkTransition = z.object({
  from: WorkState.nullable(),
  to: WorkState,
  cause: z.string(),
  actor: z.string(),
  at: z.string().datetime(),
});
export type WorkTransition = z.infer<typeof WorkTransition>;

export const WorkClaim = z.object({ holder: z.string(), number: z.number().int().positive(), until: z.string().datetime() });
export type WorkClaim = z.infer<typeof WorkClaim>;

export const WorkSubmission = z.object({ kind: z.literal("report"), ref: z.string(), submittedAt: z.string().datetime() });
export type WorkSubmission = z.infer<typeof WorkSubmission>;
export const WorkItemDetail = WorkItem.extend({
  dependencies: z.array(z.string()),
  claim: WorkClaim.nullable(),
  submission: WorkSubmission.nullable(),
  transitions: z.array(WorkTransition),
});
export type WorkItemDetail = z.infer<typeof WorkItemDetail>;

export const WorkItemList = z.object({ items: z.array(WorkItem) });
export type WorkItemList = z.infer<typeof WorkItemList>;

export const CreateWorkItemBody = z.strictObject({
  title: z.string().trim().min(1).max(200),
  description: z.string().max(16 * 1024).default(""),
  priority: z.number().int().min(-1000).max(1000).default(0),
  clientItemId: z.string().trim().min(1).max(128),
  dependencies: z.array(z.string().min(1).max(128)).max(50).default([]),
});
export type CreateWorkItemBody = z.infer<typeof CreateWorkItemBody>;

export const WorkListQuery = z.object({ state: WorkState.optional() });
export type WorkListQuery = z.infer<typeof WorkListQuery>;
export const WorkNextQuery = z.object({ count: z.coerce.number().int().min(1).max(100).default(1) });
export type WorkNextQuery = z.infer<typeof WorkNextQuery>;

export const WorkVersionBody = z.strictObject({ expectedVersion: z.number().int().positive() });
export type WorkVersionBody = z.infer<typeof WorkVersionBody>;

export const UpdateWorkItemBody = z.strictObject({
  expectedVersion: z.number().int().positive(),
  title: z.string().trim().min(1).max(200),
  description: z.string().max(16 * 1024).default(""),
  priority: z.number().int().min(-1000).max(1000),
});
export type UpdateWorkItemBody = z.infer<typeof UpdateWorkItemBody>;

export const CancelWorkItemBody = WorkVersionBody.extend({ reason: z.string().trim().min(1).max(128) });
export type CancelWorkItemBody = z.infer<typeof CancelWorkItemBody>;

export const WorkDependencyBody = z.strictObject({ dependsOnId: z.string().min(1).max(128) });
export type WorkDependencyBody = z.infer<typeof WorkDependencyBody>;

const SessionId = z.string().trim().min(1).max(128).refine((value) => !/[\u0000-\u001f\u007f-\u009f]/.test(value), "session id has a control character");
export const ClaimWorkItemBody = z.strictObject({ sessionId: SessionId, expectedVersion: z.number().int().positive() });
export type ClaimWorkItemBody = z.infer<typeof ClaimWorkItemBody>;

export const ClaimActionBody = z.strictObject({ sessionId: SessionId, claimNumber: z.number().int().positive() });
export type ClaimActionBody = z.infer<typeof ClaimActionBody>;

export const WorkClaimed = z.object({ item: WorkItem, claimNumber: z.number().int().positive(), claimUntil: z.string().datetime() });
export type WorkClaimed = z.infer<typeof WorkClaimed>;

export const ReturnWorkItemBody = WorkVersionBody.extend({ reason: z.string().trim().min(1).max(64) });
export type ReturnWorkItemBody = z.infer<typeof ReturnWorkItemBody>;

export const WorkReturnLimitBody = z.strictObject({ workReturnLimit: z.number().int().min(1).max(10) });
export type WorkReturnLimitBody = z.infer<typeof WorkReturnLimitBody>;

export const WorkReturnLimit = z.object({ workReturnLimit: z.number().int().min(1).max(10) });
export type WorkReturnLimit = z.infer<typeof WorkReturnLimit>;

export const NeedsYouCard = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("return_limit"), projectId: z.string(), itemId: z.string(), title: z.string(), reason: z.literal("return_limit"), since: z.string().datetime() }),
  z.object({ kind: z.literal("timed_out"), projectId: z.string(), itemId: z.string(), title: z.string(), reason: z.enum(["pickup", "review"]), since: z.string().datetime() }),
  z.object({ kind: z.literal("dispatch_held"), projectId: z.string(), itemId: z.string(), title: z.string(), dispatchId: z.string(), reason: z.string(), since: z.string().datetime() }),
  z.object({ kind: z.literal("sand_grant"), projectId: z.string(), itemId: z.string(), title: z.string(), dispatchId: z.string(), since: z.string().datetime() }),
  // The agent of a dispatch waits for an answer in Sand (only for the person who started the dispatch).
  z.object({
    kind: z.literal("dispatch_question"), projectId: z.string(), itemId: z.string(), title: z.string(), dispatchId: z.string(),
    sessionId: z.string(), requestKind: z.string(), since: z.string().datetime(),
  }),
  // A lead or one of its children waits for an answer in Sand (only for the owner of the lead). `itemId`: the work item
  // of the thread or of the delegation; `delegationId` is null for the lead session.
  z.object({
    kind: z.literal("lead_question"), projectId: z.string(), itemId: z.string(), title: z.string(), threadId: z.string(),
    delegationId: z.string().nullable(), sessionId: z.string(), requestKind: z.string(), since: z.string().datetime(),
  }),
]);
export type NeedsYouCard = z.infer<typeof NeedsYouCard>;
export const NeedsYouList = z.object({ items: z.array(NeedsYouCard) });
export type NeedsYouList = z.infer<typeof NeedsYouList>;
