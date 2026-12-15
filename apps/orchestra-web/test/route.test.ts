import { expect, test } from "bun:test";
import { parseRoute } from "../src/route.ts";

test("Chats, projects, settings, and retained detail routes parse", () => {
  expect(parseRoute("#/" )).toEqual({ page: "home" });
  expect(parseRoute("#/home")).toEqual({ page: "home" });
  expect(parseRoute("#/projects")).toEqual({ page: "projects" });
  expect(parseRoute("#/settings")).toEqual({ page: "settings" });
  expect(parseRoute("#/projects/p")).toEqual({ page: "project", id: "p", tab: "work" });
  expect(parseRoute("#/projects/p/work")).toEqual({ page: "project", id: "p", tab: "work" });
  expect(parseRoute("#/projects/p/chats")).toEqual({ page: "project", id: "p", tab: "chats" });
  expect(parseRoute("#/new-chat")).toEqual({ page: "new-chat" });
  expect(parseRoute("#/new-chat/proj%2Fone")).toEqual({ page: "new-chat", projectId: "proj/one" });
  expect(parseRoute("#/projects/p/settings")).toEqual({ page: "project", id: "p", tab: "settings" });
  expect(parseRoute("#/projects/proj%2Fone/sessions/session%20one")).toEqual({
    page: "session", projectId: "proj/one", sessionId: "session one",
  });
  expect(parseRoute("#/projects/p/sessions/new")).toEqual({ page: "project", id: "p", tab: "work" });
  expect(parseRoute("#/projects/p/lead/thread%20one")).toEqual({
    page: "lead-thread", projectId: "p", threadId: "thread one",
  });
  expect(parseRoute("#/projects/p/work/w")).toEqual({ page: "item", projectId: "p", itemId: "w" });
});

test("old global session and sandbox routes return to Chats", () => {
  for (const hash of ["#/sessions", "#/sessions/new", "#/sandboxes"]) {
    expect(parseRoute(hash)).toEqual({ page: "home" });
  }
});

test("old project tab bookmarks select the replacement tabs", () => {
  for (const hash of ["#/projects/p/lead", "#/projects/p/leads"]) {
    expect(parseRoute(hash)).toEqual({ page: "project", id: "p", tab: "chats" });
  }
  for (const hash of ["#/projects/p/overview", "#/projects/p/sessions"]) {
    expect(parseRoute(hash)).toEqual({ page: "project", id: "p", tab: "work" });
  }
  expect(parseRoute("#/projects/proj%2Fone/knowledge")).toEqual({ page: "project", id: "proj/one", tab: "work" });
  expect(parseRoute("#/projects/p/code")).toEqual({ page: "project", id: "p", tab: "work" });
  expect(parseRoute("#/unknown")).toEqual({ page: "projects" });
});
