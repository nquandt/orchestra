import type { Route } from "./route.ts";

export function projectIdForRoute(route: Route): string | undefined {
  if (route.page === "project") return route.id;
  if (route.page === "item" || route.page === "session" || route.page === "lead-thread") return route.projectId;
  return undefined;
}
