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
