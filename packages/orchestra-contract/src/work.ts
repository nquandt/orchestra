import { z } from "zod";
import { SessionPullRequest } from "./dispatch.ts";

export const WORK_STATES = ["proposed", "ready", "in_work", "in_review", "done", "cancelled"] as const;
export const WorkState = z.enum(WORK_STATES);
export type WorkState = z.infer<typeof WorkState>;

/**
 * The cause of a promote (`proposed` to `ready`):
 * - `person_promoted`: a person promoted the item (the web app or `POST .../promote`).
 * - `lead_promoted`: Orchestra promoted the item for a project lead (the item of a lead thread, or a delegated child).
 * - `session_promoted`: a worker session promoted the item with the agent tool `work_create`.
 * Rows from 5.5.0 and earlier have `lead_promoted` for each promote, also for a person.
 */
export const PROMOTE_CAUSES = ["person_promoted", "lead_promoted", "session_promoted"] as const;
export const PromoteCause = z.enum(PROMOTE_CAUSES);
export type PromoteCause = z.infer<typeof PromoteCause>;

/**
 * The branch rule of the session of a submission: the Sand session policy (`push-branch`) that Orchestra sent. The
 * session can push only to branches that start with `prefix`, in `repositories` (repository keys). This is the rule,
 * not the branch. The web app links to a search by this prefix only when `pullRequests` is empty.
 */
export const WorkSubmissionBranch = z.object({ prefix: z.string(), repositories: z.array(z.string()) });
export type WorkSubmissionBranch = z.infer<typeof WorkSubmissionBranch>;

/**
 * The result of the work of an item.
 * - `report`: a dispatch session. `ref`: the Sand session ID. `branch`: null for a submission from 5.5.0 and earlier,
 *   and for a session with no repository. `pullRequests`: the pull requests that the session opened, oldest first (see
 *   `SessionPullRequest`); empty when Sand does not report them (Sand 0.35.0 and older) or when the session opened none.
 * - `external`: work done outside Orchestra, recorded by a person (`POST .../record`). `ref`: the user ID of that
 *   person. `branch`: null. `pullRequests`: the pull requests that the person gave, in their order (`head`, `base` and
 *   `draft` null: not known).
 */
export const WORK_SUBMISSION_KINDS = ["report", "external"] as const;
export const WorkSubmission = z.object({
  kind: z.enum(WORK_SUBMISSION_KINDS),
  ref: z.string(),
  submittedAt: z.string().datetime(),
  branch: WorkSubmissionBranch.nullable().default(null),
  pullRequests: z.array(SessionPullRequest).default([]),
});
export type WorkSubmission = z.infer<typeof WorkSubmission>;

export const WorkLabelColor = z.enum(["teal", "pink"]);
export type WorkLabelColor = z.infer<typeof WorkLabelColor>;

/** A project label available on work items. */
export const WorkLabel = z.object({
  id: z.string(),
  projectId: z.string(),
  name: z.string(),
  color: WorkLabelColor,
});
export type WorkLabel = z.infer<typeof WorkLabel>;

export const WorkLabelList = z.object({ items: z.array(WorkLabel) });
export type WorkLabelList = z.infer<typeof WorkLabelList>;

export const CreateWorkLabelBody = z.strictObject({
  name: z.string().trim().min(1).max(48),
  color: WorkLabelColor,
});
export type CreateWorkLabelBody = z.infer<typeof CreateWorkLabelBody>;

export const UpdateWorkLabelBody = CreateWorkLabelBody;
export type UpdateWorkLabelBody = z.infer<typeof UpdateWorkLabelBody>;

const LabelIds = z.array(z.string().trim().min(1).max(128)).max(20).refine((ids) => new Set(ids).size === ids.length, "labels must be unique");
const SponsorUserId = z.string().trim().min(1).max(128).nullable();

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
  /** Only in the list of a project: the last submission of the item, or null. */
  submission: WorkSubmission.nullable().optional(),
  /** Optional so this contract parses an older service response. */
  labels: z.array(WorkLabel).optional(),
  sponsorUserId: z.string().nullable().optional(),
  agentAssignee: z.string().nullable().optional(),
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

export const WorkItemDetail = WorkItem.extend({
  dependencies: z.array(z.string()),
  claim: WorkClaim.nullable(),
  submission: WorkSubmission.nullable(),
  transitions: z.array(WorkTransition),
});
export type WorkItemDetail = z.infer<typeof WorkItemDetail>;

export const WorkItemList = z.object({ items: z.array(WorkItem) });
export type WorkItemList = z.infer<typeof WorkItemList>;

const AgentAssignee = z.string().trim().min(1).max(128).refine((name) => !/[\u0000-\u001f\u007f-\u009f]/.test(name), "agent assignee has a control character").nullable();

export const CreateWorkItemBody = z.strictObject({
  title: z.string().trim().min(1).max(200),
  description: z.string().max(16 * 1024).default(""),
  priority: z.number().int().min(-1000).max(1000).default(0),
  clientItemId: z.string().trim().min(1).max(128),
  dependencies: z.array(z.string().min(1).max(128)).max(50).default([]),
  state: z.enum(["proposed", "ready"]).optional(),
  labelIds: LabelIds.optional(),
  sponsorUserId: SponsorUserId.optional(),
  agentAssignee: AgentAssignee.optional(),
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
  labelIds: LabelIds.optional(),
  sponsorUserId: SponsorUserId.optional(),
  agentAssignee: AgentAssignee.optional(),
});
export type UpdateWorkItemBody = z.infer<typeof UpdateWorkItemBody>;

export const CancelWorkItemBody = WorkVersionBody.extend({ reason: z.string().trim().min(1).max(128) });
export type CancelWorkItemBody = z.infer<typeof CancelWorkItemBody>;

/** A GitHub pull request address: `https://github.com/<owner>/<repo>/pull/<number>`. */
const GITHUB_PULL_REQUEST = /^https:\/\/github\.com\/([A-Za-z0-9](?:[A-Za-z0-9-]{0,38}))\/([A-Za-z0-9._-]{1,100})\/pull\/([1-9][0-9]{0,9})$/;

/** The repository (`owner/repo`), number and address of a GitHub pull request address, or null. */
export function parseGitHubPullRequestUrl(url: string): { repository: string; number: number; url: string } | null {
  const match = GITHUB_PULL_REQUEST.exec(url);
  if (!match || match[2] === "." || match[2] === "..") return null;
  const number = Number(match[3]);
  if (!Number.isSafeInteger(number) || number > 2_147_483_647) return null;
  return { repository: `${match[1]}/${match[2]}`, number, url };
}

/**
 * `POST /v1/projects/{id}/work/{itemId}/record`: record work done outside Orchestra. The item moves to `done` with a
 * submission of kind `external`. `note`: a comment on the item by the caller.
 */
export const RecordWorkItemBody = z.strictObject({
  expectedVersion: z.number().int().positive(),
  pullRequests: z.array(z.string().trim().refine((value) => parseGitHubPullRequestUrl(value) !== null, "not a GitHub pull request address"))
    .min(1).max(20),
  note: z.string().trim().max(2000).optional(),
});
export type RecordWorkItemBody = z.infer<typeof RecordWorkItemBody>;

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
  // `submission`: for `review`, the submission of the item (its pull requests, or its branch rule), else null.
  z.object({
    kind: z.literal("timed_out"), projectId: z.string(), itemId: z.string(), title: z.string(), reason: z.enum(["pickup", "review"]),
    since: z.string().datetime(), submission: WorkSubmission.nullable().default(null),
  }),
  z.object({
    kind: z.literal("dispatch_held"), projectId: z.string(), itemId: z.string(), title: z.string(), dispatchId: z.string(), reason: z.string(), since: z.string().datetime(),
    version: z.number().int().positive(), pullRequests: z.array(SessionPullRequest).default([]), canSubmitForReview: z.boolean(),
  }),
  z.object({ kind: z.literal("sand_grant"), projectId: z.string(), itemId: z.string(), title: z.string(), dispatchId: z.string(), since: z.string().datetime() }),
  // The agent of a dispatch waits for an answer in Sand (only for the person who started the dispatch).
  z.object({
    kind: z.literal("dispatch_question"), projectId: z.string(), itemId: z.string(), title: z.string(), dispatchId: z.string(),
    sessionId: z.string(), requestKind: z.string(), since: z.string().datetime(),
  }),
  // A lead or one of its children waits for an answer in Sand (only for the owner of the lead). `itemId`: the work item
  // of the thread or of the delegation, null for the lead of a quick thread; `delegationId` is null for the lead session.
  z.object({
    kind: z.literal("lead_question"), projectId: z.string(), itemId: z.string().nullable(), title: z.string(), threadId: z.string(),
    delegationId: z.string().nullable(), sessionId: z.string(), requestKind: z.string(), since: z.string().datetime(),
  }),
]);
export type NeedsYouCard = z.infer<typeof NeedsYouCard>;
export const NeedsYouList = z.object({ items: z.array(NeedsYouCard) });
export type NeedsYouList = z.infer<typeof NeedsYouList>;
