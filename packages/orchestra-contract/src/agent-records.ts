import { z } from "zod";

/** A comment on a work item, written by a person or by an agent session for its person. */
export const WorkComment = z.object({
  id: z.string(), projectId: z.string(), itemId: z.string(), author: z.string(), sessionId: z.string(),
  /** Optional for older servers; sessionId remains a string so older clients can parse person comments as empty. */
  authorKind: z.enum(["person", "agent"]).optional(),
  text: z.string(), createdAt: z.string().datetime(),
});
export type WorkComment = z.infer<typeof WorkComment>;
/** `canComment` is absent on older servers; a newer web app hides the composer when it is absent. */
export const WorkCommentList = z.object({ items: z.array(WorkComment), canComment: z.boolean().optional() });
export type WorkCommentList = z.infer<typeof WorkCommentList>;

/** `POST /v1/projects/{id}/work/{itemId}/comments`: a person's idempotent work-item comment. */
export const PersonWorkCommentBody = z.strictObject({
  clientCommentId: z.string().trim().min(1).max(128).refine((value) => !/[\u0000-\u001f\u007f-\u009f]/.test(value), "comment id has a control character"),
  text: z.string().trim().min(1).max(4000),
});
export type PersonWorkCommentBody = z.infer<typeof PersonWorkCommentBody>;

/** An append-only project memory entry. */
export const ProjectMemoryEntry = z.object({
  id: z.string(), projectId: z.string(), author: z.string(), sessionId: z.string(), text: z.string(), createdAt: z.string().datetime(),
});
export type ProjectMemoryEntry = z.infer<typeof ProjectMemoryEntry>;

/** `GET /v1/projects/{id}/memory`: newest first. `before` is the `next` of the page before. */
export const ProjectMemoryQuery = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(50),
  before: z.string().trim().min(1).max(128).optional(),
});
export type ProjectMemoryQuery = z.infer<typeof ProjectMemoryQuery>;
/** A page of project memory. `next`: give it as `before` to get the older entries; null at the end. */
export const ProjectMemoryList = z.object({ items: z.array(ProjectMemoryEntry), next: z.string().nullable() });
export type ProjectMemoryList = z.infer<typeof ProjectMemoryList>;
