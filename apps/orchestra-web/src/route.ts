import { useEffect, useMemo, useState } from "react";
import type { ProjectTabId } from "./project-tabs.tsx";

/** Hash routes keep project and session IDs in the URL rather than application state. */
export type Route = { page: "home" } | { page: "sessions" } | { page: "sandboxes" } | { page: "projects" } | { page: "session-new-select" } | { page: "project"; id: string; tab?: ProjectTabId } | { page: "item"; projectId: string; itemId: string } | { page: "session"; projectId: string; sessionId: string } | { page: "session-new"; projectId: string } | { page: "lead-thread"; projectId: string; threadId: string } | { page: "settings" };

export function parseRoute(hash: string): Route {
  if (hash === "#/settings") return { page: "settings" };
  if (hash === "#/" || hash === "#/home" || hash === "") return { page: "home" };
  if (hash === "#/sessions") return { page: "sessions" };
  if (hash === "#/projects" || hash === "#/projects/") return { page: "projects" };
  if (hash === "#/sandboxes") return { page: "sandboxes" };
  if (hash === "#/sessions/new") return { page: "session-new-select" };
  const sessionNew = /^#\/projects\/([^/]+)\/sessions\/new$/.exec(hash);
  if (sessionNew) return { page: "session-new", projectId: decodeURIComponent(sessionNew[1]!) };
  const leadThread = /^#\/projects\/([^/]+)\/lead\/([^/]+)$/.exec(hash);
  if (leadThread) return { page: "lead-thread", projectId: decodeURIComponent(leadThread[1]!), threadId: decodeURIComponent(leadThread[2]!) };
  const session = /^#\/projects\/([^/]+)\/sessions\/([^/]+)$/.exec(hash);
  if (session) return { page: "session", projectId: decodeURIComponent(session[1]!), sessionId: decodeURIComponent(session[2]!) };
  const item = /^#\/projects\/([^/]+)\/work\/([^/]+)$/.exec(hash);
  if (item) return { page: "item", projectId: decodeURIComponent(item[1]!), itemId: decodeURIComponent(item[2]!) };
  const projectTab = /^#\/projects\/([^/]+)\/(overview|lead|work|sessions|leads|settings)$/.exec(hash);
  if (projectTab) return { page: "project", id: decodeURIComponent(projectTab[1]!), tab: projectTab[2] as ProjectTabId };
  // The Knowledge and Code placeholder tabs were removed in 5.1.0: an old link opens the project.
  const project = /^#\/projects\/([^/]+)(?:\/(?:knowledge|code))?$/.exec(hash);
  return project ? { page: "project", id: decodeURIComponent(project[1]!) } : { page: "projects" };
}

export const go = (route: Route) => {
  location.hash = route.page === "home"
    ? "#/"
    : route.page === "sessions"
      ? "#/sessions"
      : route.page === "projects"
        ? "#/projects"
        : route.page === "sandboxes"
          ? "#/sandboxes"
          : route.page === "session-new-select"
            ? "#/sessions/new"
            : route.page === "settings"
              ? "#/settings"
              : route.page === "project"
                ? `#/projects/${encodeURIComponent(route.id)}${route.tab ? `/${route.tab}` : ""}`
                : route.page === "item"
                  ? `#/projects/${encodeURIComponent(route.projectId)}/work/${encodeURIComponent(route.itemId)}`
                  : route.page === "session"
                    ? `#/projects/${encodeURIComponent(route.projectId)}/sessions/${encodeURIComponent(route.sessionId)}`
                    : route.page === "lead-thread"
                      ? `#/projects/${encodeURIComponent(route.projectId)}/lead/${encodeURIComponent(route.threadId)}`
                    : `#/projects/${encodeURIComponent(route.projectId)}/sessions/new`;
};

export function useRoute(): Route {
  const [hash, setHash] = useState(location.hash);
  useEffect(() => {
    const onChange = () => setHash(location.hash);
    addEventListener("hashchange", onChange);
    return () => removeEventListener("hashchange", onChange);
  }, []);
  return useMemo(() => parseRoute(hash), [hash]);
}
