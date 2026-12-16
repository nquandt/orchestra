import { useEffect, useMemo, useState } from "react";
import { DEFAULT_PROJECT_TAB, type ProjectTabId } from "./project-tabs.tsx";

/**
 * Hash routes keep project and thread IDs in the URL rather than application state.
 *
 * | Hash                                   | Page                                   |
 * | -------------------------------------- | -------------------------------------- |
 * | `#/`                                   | home: the start page                   |
 * | `#/inbox`                              | Inbox: what needs the person           |
 * | `#/threads`                            | My threads, across projects            |
 * | `#/threads?project={id}&thread={t}`    | My threads with one thread as a pane   |
 * | `#/new-thread[/{project}]`             | the start page, with the project       |
 * | `#/projects`                           | New project and archived projects      |
 * | `#/projects/{id}/overview`             | project Overview                       |
 * | `#/projects/{id}/threads`              | project Threads                        |
 * | `#/projects/{id}/threads?thread={t}`   | Threads with one thread as a pane      |
 * | `#/projects/{id}/threads/{thread}`     | one thread                             |
 * | `#/projects/{id}/work`                 | project Work (the board)               |
 * | `#/projects/{id}/work?item={item}`     | Work with the flyout of one item       |
 * | `#/projects/{id}/work/{item}`          | one work item                          |
 * | `#/projects/{id}/settings`             | project Settings                       |
 * | `#/projects/{id}/sessions/{session}`   | one project session                    |
 * | `#/settings`                           | the person's settings                  |
 *
 * Old hashes (`#/new-chat`, `/chats`, `/lead`, `/lead/{thread}`, …) still parse; `canonicalHash` gives their new form.
 */
export type Route =
  | { page: "home" }
  | { page: "inbox" }
  | { page: "threads"; pane?: ThreadRef }
  | { page: "projects" }
  | { page: "project"; id: string; tab?: ProjectTabId; item?: string; thread?: string }
  | { page: "new-thread"; projectId?: string }
  | { page: "item"; projectId: string; itemId: string }
  | { page: "session"; projectId: string; sessionId: string }
  | { page: "thread"; projectId: string; threadId: string }
  | { page: "settings" };

/** A thread: its project and its id. */
export interface ThreadRef { projectId: string; threadId: string }

const decode = (value: string) => decodeURIComponent(value);
const encode = (value: string) => encodeURIComponent(value);

export function parseRoute(hash: string): Route {
  if (hash === "#/settings") return { page: "settings" };
  if (hash === "#/inbox") return { page: "inbox" };
  if (hash === "#/threads") return { page: "threads" };
  // My threads with a thread in the second pane (from 1920 px): the link names the thread, so it can be shared.
  const threadsPane = /^#\/threads\?project=([^&/]+)&thread=([^&/]+)$/.exec(hash);
  if (threadsPane) return { page: "threads", pane: { projectId: decode(threadsPane[1]!), threadId: decode(threadsPane[2]!) } };
  if (hash === "#/" || hash === "#/home" || hash === "" || hash === "#/sessions" || hash === "#/sessions/new" || hash === "#/sandboxes") {
    return { page: "home" };
  }
  if (hash === "#/projects" || hash === "#/projects/") return { page: "projects" };
  // `new-chat` is the hash before 5.14.0.
  const newThread = /^#\/new-(?:thread|chat)(?:\/([^/]+))?$/.exec(hash);
  if (newThread) return { page: "new-thread", ...(newThread[1] ? { projectId: decode(newThread[1]) } : {}) };

  // `lead/{thread}` is the thread hash before 5.14.0.
  const thread = /^#\/projects\/([^/]+)\/(?:threads|lead)\/([^/]+)$/.exec(hash);
  if (thread) return { page: "thread", projectId: decode(thread[1]!), threadId: decode(thread[2]!) };
  const sessionNew = /^#\/projects\/([^/]+)\/sessions\/new$/.exec(hash);
  if (sessionNew) return { page: "project", id: decode(sessionNew[1]!), tab: "work" };
  const session = /^#\/projects\/([^/]+)\/sessions\/([^/]+)$/.exec(hash);
  if (session) return { page: "session", projectId: decode(session[1]!), sessionId: decode(session[2]!) };
  // The Work page with the flyout of one item: a link to it opens the board and the flyout.
  const flyout = /^#\/projects\/([^/]+)\/work\?item=([^&/]+)$/.exec(hash);
  if (flyout) return { page: "project", id: decode(flyout[1]!), tab: "work", item: decode(flyout[2]!) };
  // A project's Threads with a thread in the second pane.
  const projectPane = /^#\/projects\/([^/]+)\/threads\?thread=([^&/]+)$/.exec(hash);
  if (projectPane) return { page: "project", id: decode(projectPane[1]!), tab: "threads", thread: decode(projectPane[2]!) };
  const item = /^#\/projects\/([^/]+)\/work\/([^/]+)$/.exec(hash);
  if (item) return { page: "item", projectId: decode(item[1]!), itemId: decode(item[2]!) };

  const projectTab = /^#\/projects\/([^/]+)\/(overview|threads|work|settings|chats|lead|leads|sessions)$/.exec(hash);
  if (projectTab) {
    const name = projectTab[2]!;
    // Old tabs: Chats, Lead and Leads are Threads; Sessions is Work.
    const tab: ProjectTabId = name === "chats" || name === "lead" || name === "leads" ? "threads" : name === "sessions" ? "work" : name as ProjectTabId;
    return { page: "project", id: decode(projectTab[1]!), tab };
  }
  // The removed Knowledge and Code tabs were project overview links; they open the default tab.
  const project = /^#\/projects\/([^/]+)(?:\/(?:knowledge|code))?$/.exec(hash);
  return project ? { page: "project", id: decode(project[1]!), tab: DEFAULT_PROJECT_TAB } : { page: "projects" };
}

/** The hash of a route. A project route with no tab opens the default tab. */
export function routeHash(route: Route): string {
  switch (route.page) {
    case "home": return "#/";
    case "inbox": return "#/inbox";
    case "threads": return route.pane ? `#/threads?project=${encode(route.pane.projectId)}&thread=${encode(route.pane.threadId)}` : "#/threads";
    case "projects": return "#/projects";
    case "settings": return "#/settings";
    case "project": {
      const tab = route.tab ?? DEFAULT_PROJECT_TAB;
      const query = tab === "work" && route.item ? `?item=${encode(route.item)}` : tab === "threads" && route.thread ? `?thread=${encode(route.thread)}` : "";
      return `#/projects/${encode(route.id)}/${tab}${query}`;
    }
    case "new-thread": return route.projectId ? `#/new-thread/${encode(route.projectId)}` : "#/new-thread";
    case "item": return `#/projects/${encode(route.projectId)}/work/${encode(route.itemId)}`;
    case "session": return `#/projects/${encode(route.projectId)}/sessions/${encode(route.sessionId)}`;
    case "thread": return `#/projects/${encode(route.projectId)}/threads/${encode(route.threadId)}`;
  }
}

/** Hashes of 5.13.0 and earlier that have a new form. */
const LEGACY_HASH = /^#\/(?:new-chat(?:\/[^/]+)?|projects\/[^/]+\/(?:chats|lead|leads|lead\/[^/]+))$/;

/**
 * The new form of an old hash, else null: the page replaces an old hash with it (no new history entry), so a bookmark
 * of a chat opens its thread and the address bar shows the thread hash. Other hashes stay as they are.
 */
export function canonicalHash(hash: string): string | null {
  if (!LEGACY_HASH.test(hash)) return null;
  return routeHash(parseRoute(hash));
}

/** The thread in the second pane of a list route (My threads, a project's Threads), else null. */
export function paneThread(route: Route): ThreadRef | null {
  if (route.page === "threads") return route.pane ?? null;
  if (route.page === "project" && route.tab === "threads" && route.thread) return { projectId: route.id, threadId: route.thread };
  return null;
}

/** The list route with another thread in its pane (null: no pane). Other routes do not change. */
export function withPaneThread(route: Route, thread: ThreadRef | null): Route {
  if (route.page === "threads") return thread ? { page: "threads", pane: thread } : { page: "threads" };
  if (route.page === "project" && route.tab === "threads") {
    const list: Route = { page: "project", id: route.id, tab: "threads" };
    if (!thread) return list;
    return thread.projectId === route.id ? { ...list, thread: thread.threadId } : { page: "thread", ...thread };
  }
  return route;
}

/**
 * Where a click on a thread row of a list goes: from 1920 px (`pane`) the list with the thread in its second pane,
 * else the thread page, as before.
 */
export function threadOpenRoute(route: Route, thread: ThreadRef, pane: boolean): Route {
  const listRoute = route.page === "threads" || (route.page === "project" && route.tab === "threads");
  return pane && listRoute ? withPaneThread(route, thread) : { page: "thread", ...thread };
}

/** A pane link opened below 1920 px (no second pane): the thread page of its thread, else null. */
export function paneFallbackRoute(route: Route, pane: boolean): Route | null {
  const thread = paneThread(route);
  return thread && !pane ? { page: "thread", ...thread } : null;
}

export type RouteLeaveGuard = (nextHash: string) => boolean;
let routeLeaveGuard: RouteLeaveGuard | null = null;

export function registerRouteLeaveGuard(guard: RouteLeaveGuard): () => void {
  routeLeaveGuard = guard;
  return () => { if (routeLeaveGuard === guard) routeLeaveGuard = null; };
}

export function clearRouteLeaveGuard(): void {
  routeLeaveGuard = null;
}

const blockedByDraft = (hash: string): boolean => routeLeaveGuard?.(hash) === true;

export const go = (route: Route) => {
  const hash = routeHash(route);
  if (location.hash === hash || blockedByDraft(hash)) return;
  location.hash = hash;
};

/** Go to a route with no new history entry (j/k in the work item flyout): the page reads the new hash at once. */
export const replaceRoute = (route: Route) => {
  const hash = routeHash(route);
  if (location.hash === hash || blockedByDraft(hash)) return;
  history.replaceState(history.state, "", hash);
  dispatchEvent(new HashChangeEvent("hashchange"));
};

export function useRoute(): Route {
  const [hash, setHash] = useState(location.hash);
  useEffect(() => {
    const onChange = (event?: HashChangeEvent) => {
      if (event && routeLeaveGuard && blockedByDraft(location.hash)) {
        const previous = new URL(event.oldURL || location.href, location.href);
        history.replaceState(history.state, "", `${previous.pathname}${previous.search}${previous.hash}`);
        return;
      }
      const canonical = canonicalHash(location.hash);
      if (canonical) history.replaceState(history.state, "", canonical);
      setHash(location.hash);
    };
    onChange();
    addEventListener("hashchange", onChange);
    return () => removeEventListener("hashchange", onChange);
  }, []);
  return useMemo(() => parseRoute(hash), [hash]);
}
