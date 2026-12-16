// The Orchestra page of a canvas `navigate` target, always in the project of the page.
import type { CanvasNavigateTarget } from "@orchestra/orchestra-contract/canvas.ts";
import type { Route } from "../route.ts";

export function routeOfTarget(target: CanvasNavigateTarget, projectId: string): Route {
  const page = typeof target === "string" ? target : "page" in target ? target.page : null;
  if (typeof target === "object" && "workItem" in target) return { page: "item", projectId, itemId: target.workItem };
  if (typeof target === "object" && "thread" in target) return { page: "thread", projectId, threadId: target.thread };
  switch (page) {
    case "inbox": return { page: "inbox" };
    case "new-thread": return { page: "new-thread", projectId };
    case "threads": case "work": case "settings": case "overview": return { page: "project", id: projectId, tab: page };
    default: return { page: "project", id: projectId, tab: "overview" };
  }
}
