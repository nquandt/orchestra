import { z } from "zod";

/** A comment on a work item, written by an agent session for its person. */
export const WorkComment = z.object({
  id: z.string(), projectId: z.string(), itemId: z.string(), author: z.string(), sessionId: z.string(),
  text: z.string(), createdAt: z.string().datetime(),
});
export type WorkComment = z.infer<typeof WorkComment>;
export const WorkCommentList = z.object({ items: z.array(WorkComment) });
export type WorkCommentList = z.infer<typeof WorkCommentList>;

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
