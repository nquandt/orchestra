import { expect, test } from "bun:test";
import { canonicalHash, go, paneFallbackRoute, paneThread, parseRoute, registerRouteLeaveGuard, routeHash, threadOpenRoute, withPaneThread, type Route } from "../src/route.ts";

test("the start page, Inbox, My threads, projects, settings and detail routes parse", () => {
  expect(parseRoute("#/")).toEqual({ page: "home" });
  expect(parseRoute("#/home")).toEqual({ page: "home" });
  expect(parseRoute("#/inbox")).toEqual({ page: "inbox" });
  expect(parseRoute("#/threads")).toEqual({ page: "threads" });
  expect(parseRoute("#/projects")).toEqual({ page: "projects" });
  expect(parseRoute("#/settings")).toEqual({ page: "settings" });
  expect(parseRoute("#/projects/p")).toEqual({ page: "project", id: "p", tab: "overview" });
  expect(parseRoute("#/projects/p/overview")).toEqual({ page: "project", id: "p", tab: "overview" });
  expect(parseRoute("#/projects/p/threads")).toEqual({ page: "project", id: "p", tab: "threads" });
  expect(parseRoute("#/projects/p/work")).toEqual({ page: "project", id: "p", tab: "work" });
  expect(parseRoute("#/projects/p/settings")).toEqual({ page: "project", id: "p", tab: "settings" });
  expect(parseRoute("#/new-thread")).toEqual({ page: "new-thread" });
  expect(parseRoute("#/new-thread/proj%2Fone")).toEqual({ page: "new-thread", projectId: "proj/one" });
  expect(parseRoute("#/projects/proj%2Fone/sessions/session%20one")).toEqual({
    page: "session", projectId: "proj/one", sessionId: "session one",
  });
  expect(parseRoute("#/projects/p/sessions/new")).toEqual({ page: "project", id: "p", tab: "work" });
  expect(parseRoute("#/projects/p/threads/thread%20one")).toEqual({ page: "thread", projectId: "p", threadId: "thread one" });
  expect(parseRoute("#/projects/p/work/w")).toEqual({ page: "item", projectId: "p", itemId: "w" });
});
test("an unsaved settings draft can stop route actions before the hash changes", () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, "location");
  const fakeLocation = { hash: "#/projects/sample/settings" };
  Object.defineProperty(globalThis, "location", { configurable: true, writable: true, value: fakeLocation });
  let attempted: string | null = null;
  const unregister = registerRouteLeaveGuard((hash) => { attempted = hash; return true; });
  try {
    go({ page: "projects" });
    expect(fakeLocation.hash).toBe("#/projects/sample/settings");
    expect(attempted).toBe("#/projects");
  } finally {
    unregister();
    if (original) Object.defineProperty(globalThis, "location", original);
    else Reflect.deleteProperty(globalThis, "location");
  }
});

test("every route gives a hash that parses back to it", () => {
  const routes: Route[] = [
    { page: "home" }, { page: "inbox" }, { page: "threads" }, { page: "projects" }, { page: "settings" },
    { page: "project", id: "p/1", tab: "overview" }, { page: "project", id: "p/1", tab: "threads" },
    { page: "project", id: "p/1", tab: "work" }, { page: "project", id: "p/1", tab: "settings" },
    { page: "new-thread" }, { page: "new-thread", projectId: "p 1" },
    { page: "item", projectId: "p", itemId: "w 1" }, { page: "session", projectId: "p", sessionId: "s/1" },
    { page: "thread", projectId: "p", threadId: "t 1" },
    { page: "threads", pane: { projectId: "p/1", threadId: "t 1" } }, { page: "project", id: "p/1", tab: "threads", thread: "t&1" },
  ];
  for (const route of routes) expect(parseRoute(routeHash(route))).toEqual(route);
  expect(routeHash({ page: "project", id: "p" })).toBe("#/projects/p/overview");
  expect(routeHash({ page: "thread", projectId: "p", threadId: "t" })).toBe("#/projects/p/threads/t");
});

test("old global session and sandbox routes return to the start page", () => {
  for (const hash of ["#/sessions", "#/sessions/new", "#/sandboxes"]) {
    expect(parseRoute(hash)).toEqual({ page: "home" });
  }
});

test("old chat hashes open the thread pages, and their new form replaces them", () => {
  expect(parseRoute("#/new-chat")).toEqual({ page: "new-thread" });
  expect(parseRoute("#/new-chat/proj%2Fone")).toEqual({ page: "new-thread", projectId: "proj/one" });
  for (const hash of ["#/projects/p/chats", "#/projects/p/lead", "#/projects/p/leads"]) {
    expect(parseRoute(hash)).toEqual({ page: "project", id: "p", tab: "threads" });
    expect(canonicalHash(hash)).toBe("#/projects/p/threads");
  }
  expect(parseRoute("#/projects/p/lead/thread%20one")).toEqual({ page: "thread", projectId: "p", threadId: "thread one" });
  expect(canonicalHash("#/projects/p/lead/thread%20one")).toBe("#/projects/p/threads/thread%20one");
  expect(canonicalHash("#/new-chat")).toBe("#/new-thread");
  expect(canonicalHash("#/new-chat/proj%2Fone")).toBe("#/new-thread/proj%2Fone");
  // New hashes and other hashes stay as they are.
  for (const hash of ["#/", "#/inbox", "#/threads", "#/projects/p/threads", "#/projects/p/threads/t", "#/projects/p/work", "#/new-thread", "#/sessions"]) {
    expect(canonicalHash(hash)).toBeNull();
  }
});

test("other old project tab bookmarks: Sessions opens Work, Knowledge and Code open the Overview", () => {
  expect(parseRoute("#/projects/p/sessions")).toEqual({ page: "project", id: "p", tab: "work" });
  expect(parseRoute("#/projects/proj%2Fone/knowledge")).toEqual({ page: "project", id: "proj/one", tab: "overview" });
  expect(parseRoute("#/projects/p/code")).toEqual({ page: "project", id: "p", tab: "overview" });
  expect(parseRoute("#/unknown")).toEqual({ page: "projects" });
});

test("the work item flyout has its own shareable hash on the Work page", () => {
  expect(parseRoute("#/projects/p/work?item=wi_1")).toEqual({ page: "project", id: "p", tab: "work", item: "wi_1" });
  expect(parseRoute("#/projects/p%2F1/work?item=w%201")).toEqual({ page: "project", id: "p/1", tab: "work", item: "w 1" });
  expect(routeHash({ page: "project", id: "p", tab: "work", item: "w 1" })).toBe("#/projects/p/work?item=w%201");
  // Only the Work page takes an item; another tab drops it.
  expect(routeHash({ page: "project", id: "p", tab: "threads", item: "w" })).toBe("#/projects/p/threads");
  expect(canonicalHash("#/projects/p/work?item=w")).toBeNull();
  // The full page stays its own route.
  expect(parseRoute("#/projects/p/work/w")).toEqual({ page: "item", projectId: "p", itemId: "w" });
});

test("a thread in the second pane is in the address, so a link opens the same pane", () => {
  expect(parseRoute("#/threads?project=p%201&thread=t1")).toEqual({ page: "threads", pane: { projectId: "p 1", threadId: "t1" } });
  expect(parseRoute("#/projects/p/threads?thread=t1")).toEqual({ page: "project", id: "p", tab: "threads", thread: "t1" });
  expect(routeHash({ page: "threads", pane: { projectId: "p", threadId: "t" } })).toBe("#/threads?project=p&thread=t");
  expect(routeHash({ page: "project", id: "p", tab: "threads", thread: "t" })).toBe("#/projects/p/threads?thread=t");
  // A thread on another tab is not a pane.
  expect(routeHash({ page: "project", id: "p", tab: "work", thread: "t" })).toBe("#/projects/p/work");
  expect(paneThread(parseRoute("#/projects/p/threads?thread=t"))).toEqual({ projectId: "p", threadId: "t" });
  expect(paneThread(parseRoute("#/threads"))).toBeNull();
  expect(paneThread(parseRoute("#/projects/p/threads/t"))).toBeNull();
});

test("a click on a thread row opens the pane from 1920 px, else the thread page", () => {
  const thread = { projectId: "p", threadId: "t" };
  expect(threadOpenRoute({ page: "threads" }, thread, true)).toEqual({ page: "threads", pane: thread });
  expect(threadOpenRoute({ page: "project", id: "p", tab: "threads" }, thread, true)).toEqual({ page: "project", id: "p", tab: "threads", thread: "t" });
  expect(threadOpenRoute({ page: "threads" }, thread, false)).toEqual({ page: "thread", ...thread });
  expect(threadOpenRoute({ page: "project", id: "p", tab: "threads", thread: "old" }, thread, false)).toEqual({ page: "thread", ...thread });
  // Only the lists have a pane.
  expect(threadOpenRoute({ page: "inbox" }, thread, true)).toEqual({ page: "thread", ...thread });
  expect(withPaneThread({ page: "project", id: "p", tab: "threads", thread: "t" }, null)).toEqual({ page: "project", id: "p", tab: "threads" });
  expect(withPaneThread({ page: "threads", pane: thread }, null)).toEqual({ page: "threads" });
});

test("a pane link opened below 1920 px opens the thread page", () => {
  expect(paneFallbackRoute(parseRoute("#/threads?project=p&thread=t"), false)).toEqual({ page: "thread", projectId: "p", threadId: "t" });
  expect(paneFallbackRoute(parseRoute("#/projects/p/threads?thread=t"), false)).toEqual({ page: "thread", projectId: "p", threadId: "t" });
  expect(paneFallbackRoute(parseRoute("#/threads?project=p&thread=t"), true)).toBeNull();
  expect(paneFallbackRoute(parseRoute("#/threads"), false)).toBeNull();
});
