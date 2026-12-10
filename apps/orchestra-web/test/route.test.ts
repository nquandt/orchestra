import { expect, test } from "bun:test";
import { parseRoute } from "../src/route.ts";

test("Home, Sessions, project tabs, and existing hash routes parse consistently", () => {
  expect(parseRoute("#/" )).toEqual({ page: "home" });
  expect(parseRoute("#/home")).toEqual({ page: "home" });
  expect(parseRoute("#/sessions")).toEqual({ page: "sessions" });
  expect(parseRoute("#/sessions/new")).toEqual({ page: "session-new-select" });
  expect(parseRoute("#/projects")).toEqual({ page: "projects" });
  expect(parseRoute("#/sandboxes")).toEqual({ page: "sandboxes" });
  expect(parseRoute("#/projects/proj%2Fone/sessions/session%20one")).toEqual({
    page: "session", projectId: "proj/one", sessionId: "session one",
  });
  expect(parseRoute("#/projects/proj%2Fone/sessions/new")).toEqual({ page: "session-new", projectId: "proj/one" });
  expect(parseRoute("#/projects/p/work/w")).toEqual({ page: "item", projectId: "p", itemId: "w" });
  // The removed Knowledge and Code tabs: an old link opens the project.
  expect(parseRoute("#/projects/proj%2Fone/knowledge")).toEqual({ page: "project", id: "proj/one" });
  expect(parseRoute("#/projects/p/code")).toEqual({ page: "project", id: "p" });
  expect(parseRoute("#/projects/p/leads")).toEqual({ page: "project", id: "p", tab: "leads" });
  expect(parseRoute("#/projects/p/settings")).toEqual({ page: "project", id: "p", tab: "settings" });
  expect(parseRoute("#/projects/p")).toEqual({ page: "project", id: "p" });
  expect(parseRoute("#/settings")).toEqual({ page: "settings" });
  expect(parseRoute("#/unknown")).toEqual({ page: "projects" });
});
