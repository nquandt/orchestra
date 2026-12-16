import { expect, test } from "bun:test";
import { canonicalHash, parseRoute, routeHash, type Route } from "../src/route.ts";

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

test("every route gives a hash that parses back to it", () => {
  const routes: Route[] = [
    { page: "home" }, { page: "inbox" }, { page: "threads" }, { page: "projects" }, { page: "settings" },
    { page: "project", id: "p/1", tab: "overview" }, { page: "project", id: "p/1", tab: "threads" },
    { page: "project", id: "p/1", tab: "work" }, { page: "project", id: "p/1", tab: "settings" },
    { page: "new-thread" }, { page: "new-thread", projectId: "p 1" },
    { page: "item", projectId: "p", itemId: "w 1" }, { page: "session", projectId: "p", sessionId: "s/1" },
    { page: "thread", projectId: "p", threadId: "t 1" },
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
