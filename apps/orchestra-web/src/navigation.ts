import { allows, type Project } from "@orchestra/orchestra-contract";
import { DEFAULT_PROJECT_TAB, type ProjectTabId } from "./project-tabs.tsx";
import type { Route } from "./route.ts";

export function projectIdForRoute(route: Route): string | undefined {
  if (route.page === "project") return route.id;
  if (route.page === "item" || route.page === "session" || route.page === "thread") return route.projectId;
  if (route.page === "new-thread") return route.projectId;
  return undefined;
}

/**
 * The project of a create action from any page (New work item, New thread): the current page's project when the
 * person may write to it, else the Workspace, else the only project they may write to. Undefined: no such project.
 */
export function defaultCreateProjectId(projects: readonly Pick<Project, "id" | "kind" | "state" | "role">[], currentProjectId?: string): string | undefined {
  const writable = projects.filter((project) => project.state === "active" && allows(project.role, "write"));
  if (currentProjectId && writable.some((project) => project.id === currentProjectId)) return currentProjectId;
  return writable.find((project) => project.kind === "workspace")?.id ?? (writable.length === 1 ? writable[0]!.id : undefined);
}

/**
 * The project of a Go to action that needs one (Go to Work): the current page's project, else the Workspace, else the
 * first active project. Undefined: no active project.
 */
export function defaultGoToProjectId(projects: readonly Pick<Project, "id" | "kind" | "state">[], currentProjectId?: string): string | undefined {
  const active = projects.filter((project) => project.state === "active");
  if (currentProjectId && active.some((project) => project.id === currentProjectId)) return currentProjectId;
  return active.find((project) => project.kind === "workspace")?.id ?? active[0]?.id;
}

/** Whether a route is one page of a project (its tabs, an item, a session or a thread): the sidebar marks the project. */
export function routeInProject(route: Route, projectId: string): boolean {
  return projectIdForRoute(route) === projectId && route.page !== "new-thread";
}

/** The project page that a route belongs to, for the sidebar: an item or a session is Work, a thread is Threads. */
export function projectTabForRoute(route: Route): ProjectTabId | undefined {
  if (route.page === "project") return route.tab ?? DEFAULT_PROJECT_TAB;
  if (route.page === "item" || route.page === "session") return "work";
  if (route.page === "thread") return "threads";
  return undefined;
}
