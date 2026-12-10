import { z } from "zod";
import type { ProjectRepo } from "./projects.ts";

const SessionId = z.string().trim().min(1).max(128).refine((value) => !/[\u0000-\u001f\u007f-\u009f]/.test(value), "session id has a control character");
const ClientItemId = z.string().trim().min(1).max(128);
const SandboxName = z.string().trim().min(1).max(128).refine((value) => !/[\u0000-\u001f\u007f-\u009f]/.test(value), "sandbox name has a control character");

/** The client-core input needed to create one private project chat in Sand. */
export interface ProjectSessionInput {
  newSandbox: true;
  sandboxName?: string;
  repos: [];
  /** Empty when the project has no repository bindings; Sand starts the session in an empty folder. */
  repositoryBindings: { repo: string; baseBranch?: string }[];
  labels: { "orchestra.project": string; "orchestra.work": string };
  backendId: string;
  harness: "omp";
  environment: "";
  prompt: string;
  model?: string;
  approvalMode?: "auto" | "ask";
}

/** Derive a compact work title from the first prompt line, with a sandbox fallback for prompt-less sessions. */
export function sessionWorkItemTitle(prompt: string, sandboxName: string): string {
  const firstLine = prompt.split(/\r?\n/, 1)[0]?.trim() ?? "";
  const fallback = sandboxName.trim() ? `Session in ${sandboxName.trim()}` : "Project session";
  const title = firstLine || fallback;
  const characters = Array.from(title);
  return characters.length <= 80 ? title : `${characters.slice(0, 77).join("").trimEnd()}...`;
}

export const CreateSessionWorkItemBody = z.strictObject({
  clientItemId: ClientItemId,
  prompt: z.string().max(16 * 1024),
  sandboxName: SandboxName,
});
export type CreateSessionWorkItemBody = z.infer<typeof CreateSessionWorkItemBody>;

export const LinkProjectSessionBody = z.strictObject({
  sessionId: SessionId,
  sandboxName: SandboxName,
  workItemId: z.string().trim().min(1).max(128).optional(),
  clientItemId: ClientItemId.optional(),
  title: z.string().trim().min(1).max(200).optional(),
  prompt: z.string().max(16 * 1024).optional(),
}).refine((value) => value.workItemId !== undefined || value.clientItemId !== undefined, {
  message: "clientItemId is required when no work item is selected",
});
export type LinkProjectSessionBody = z.infer<typeof LinkProjectSessionBody>;


export const SessionWorkLink = z.object({
  projectId: z.string(),
  itemId: z.string(),
  workItemTitle: z.string(),
  workItemState: z.enum(["proposed", "ready", "in_work", "in_review", "done", "cancelled"]),
  sessionId: SessionId,
  sandboxName: SandboxName,
  linkedAt: z.string().datetime(),
  linkedBy: z.string(),
  role: z.enum(["primary", "follow-up"]),
});
export type SessionWorkLink = z.infer<typeof SessionWorkLink>;
export const SessionWorkLinkList = z.object({ items: z.array(SessionWorkLink) });
export type SessionWorkLinkList = z.infer<typeof SessionWorkLinkList>;

/** Keep the web app and CLI on the same project-session contract and repository ordering. */
export function createProjectSessionInput(input: {
  projectId: string;
  workItemId: string;
  backendId: string;
  repositories: ProjectRepo[];
  prompt?: string;
  model?: string;
  sandboxName?: string;
  approvalMode?: "auto" | "ask";
}): ProjectSessionInput {
  return {
    newSandbox: true,
    ...(input.sandboxName ? { sandboxName: input.sandboxName } : {}),
    repos: [],
    repositoryBindings: input.repositories.map(({ repo, baseBranch }) => ({ repo, ...(baseBranch ? { baseBranch } : {}) })),
    labels: { "orchestra.project": input.projectId, "orchestra.work": input.workItemId },
    backendId: input.backendId,
    harness: "omp",
    environment: "",
    prompt: input.prompt ?? "",
    ...(input.model ? { model: input.model } : {}),
    ...(input.approvalMode ? { approvalMode: input.approvalMode } : {}),
  };
}
