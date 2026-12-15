import { useEffect, useMemo, useState } from "react";
import type { ProjectTabId } from "./project-tabs.tsx";

/** Hash routes keep project and session IDs in the URL rather than application state. */
export type Route =
  | { page: "home" }
  | { page: "projects" }
  | { page: "project"; id: string; tab?: ProjectTabId }
  | { page: "new-chat"; projectId?: string }
  | { page: "item"; projectId: string; itemId: string }
  | { page: "session"; projectId: string; sessionId: string }
  | { page: "lead-thread"; projectId: string; threadId: string }
  | { page: "settings" };

export function parseRoute(hash: string): Route {
  if (hash === "#/settings") return { page: "settings" };
  if (hash === "#/" || hash === "#/home" || hash === "" || hash === "#/sessions" || hash === "#/sessions/new" || hash === "#/sandboxes") {
    return { page: "home" };
  }
  if (hash === "#/projects" || hash === "#/projects/") return { page: "projects" };
  const newChat = /^#\/new-chat(?:\/([^/]+))?$/.exec(hash);
  if (newChat) return { page: "new-chat", ...(newChat[1] ? { projectId: decodeURIComponent(newChat[1]) } : {}) };


  const leadThread = /^#\/projects\/([^/]+)\/lead\/([^/]+)$/.exec(hash);
  if (leadThread) return { page: "lead-thread", projectId: decodeURIComponent(leadThread[1]!), threadId: decodeURIComponent(leadThread[2]!) };
  const sessionNew = /^#\/projects\/([^/]+)\/sessions\/new$/.exec(hash);
  if (sessionNew) return { page: "project", id: decodeURIComponent(sessionNew[1]!), tab: "work" };
  const session = /^#\/projects\/([^/]+)\/sessions\/([^/]+)$/.exec(hash);
  if (session) return { page: "session", projectId: decodeURIComponent(session[1]!), sessionId: decodeURIComponent(session[2]!) };
  const item = /^#\/projects\/([^/]+)\/work\/([^/]+)$/.exec(hash);
  if (item) return { page: "item", projectId: decodeURIComponent(item[1]!), itemId: decodeURIComponent(item[2]!) };

  const projectTab = /^#\/projects\/([^/]+)\/(overview|chats|lead|work|sessions|leads|settings)$/.exec(hash);
  if (projectTab) {
    const oldTab = projectTab[2]!;
    const tab: ProjectTabId = oldTab === "lead" || oldTab === "leads" ? "chats" : oldTab === "overview" || oldTab === "sessions" ? "work" : oldTab as ProjectTabId;
    return { page: "project", id: decodeURIComponent(projectTab[1]!), tab };
  }
  // The removed Knowledge and Code tabs were project overview links; they now open Work.
  const project = /^#\/projects\/([^/]+)(?:\/(?:knowledge|code))?$/.exec(hash);
  return project ? { page: "project", id: decodeURIComponent(project[1]!), tab: "work" } : { page: "projects" };
}

export const go = (route: Route) => {
  location.hash = route.page === "home"
    ? "#/"
    : route.page === "projects"
      ? "#/projects"
      : route.page === "settings"
        ? "#/settings"
        : route.page === "project"
          ? `#/projects/${encodeURIComponent(route.id)}/${route.tab ?? "work"}`
          : route.page === "new-chat"
            ? route.projectId ? `#/new-chat/${encodeURIComponent(route.projectId)}` : "#/new-chat"
            : route.page === "item"
              ? `#/projects/${encodeURIComponent(route.projectId)}/work/${encodeURIComponent(route.itemId)}`
              : route.page === "session"
                ? `#/projects/${encodeURIComponent(route.projectId)}/sessions/${encodeURIComponent(route.sessionId)}`
                : `#/projects/${encodeURIComponent(route.projectId)}/lead/${encodeURIComponent(route.threadId)}`;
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
