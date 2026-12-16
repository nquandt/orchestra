// The kind of a thread in the web app: its label in the thread lists and the thread header, the link of a work thread to
// its work item, and the work thread that "Start a thread about this" makes on a work item.
import type { LeadThread, LeadThreadCreateBody, WorkItem } from "@orchestra/orchestra-contract";
import { routeHash } from "./route.ts";

/** The label of the kind: Quick (no work item) or Work (bound to one work item). */
export function threadKindLabel(thread: Pick<LeadThread, "kind">): "Quick" | "Work" {
  return thread.kind === "work" ? "Work" : "Quick";
}

/** The page of the work item of a work thread, else null. */
export function threadWorkItemHref(thread: Pick<LeadThread, "kind" | "projectId" | "workItemId">): string | null {
  if (thread.kind !== "work" || !thread.workItemId) return null;
  return routeHash({ page: "item", projectId: thread.projectId, itemId: thread.workItemId });
}

/** A work thread can start from a proposed or a ready item (the server makes a proposed item ready; the lead claims it). */
export function canStartWorkThread(item: Pick<WorkItem, "state">): boolean {
  return item.state === "proposed" || item.state === "ready";
}

const PROMPT_LIMIT = 16 * 1024;

/** The create call of "Start a thread about this": a work thread about the item, with its title and its brief. */
export function workThreadInput(item: Pick<WorkItem, "id" | "title" | "description">, clientThreadId: string): LeadThreadCreateBody {
  const brief = item.description.trim();
  const prompt = `Let's talk about this work item: ${item.title}${brief ? `\n\nIts brief:\n${brief}` : ""}`;
  return { clientThreadId, title: item.title.slice(0, 200), workItemId: item.id, prompt: prompt.slice(0, PROMPT_LIMIT) };
}
