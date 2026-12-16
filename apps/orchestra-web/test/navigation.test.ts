import { expect, test } from "bun:test";
import type { Project } from "@orchestra/orchestra-contract";
import { defaultCreateProjectId, defaultGoToProjectId, projectIdForRoute, projectTabForRoute, routeInProject } from "../src/navigation.ts";
import { parseRoute } from "../src/route.ts";

test("project context follows project, item, session, thread and new thread routes", () => {
  for (const hash of ["#/projects/p/work", "#/projects/p/overview", "#/projects/p/work/w", "#/projects/p/sessions/s", "#/projects/p/threads/t", "#/projects/p/lead/t", "#/new-thread/p"]) {
    expect(projectIdForRoute(parseRoute(hash))).toBe("p");
  }
  for (const hash of ["#/settings", "#/inbox", "#/threads", "#/", "#/new-thread"]) {
    expect(projectIdForRoute(parseRoute(hash))).toBeUndefined();
  }
});

test("the sidebar marks the project page of a route; New thread marks no project", () => {
  expect(projectTabForRoute(parseRoute("#/projects/p"))).toBe("overview");
  expect(projectTabForRoute(parseRoute("#/projects/p/overview"))).toBe("overview");
  expect(projectTabForRoute(parseRoute("#/projects/p/work/w"))).toBe("work");
  expect(projectTabForRoute(parseRoute("#/projects/p/sessions/s"))).toBe("work");
  expect(projectTabForRoute(parseRoute("#/projects/p/threads/t"))).toBe("threads");
  expect(projectTabForRoute(parseRoute("#/inbox"))).toBeUndefined();
  expect(routeInProject(parseRoute("#/projects/p/threads/t"), "p")).toBe(true);
  expect(routeInProject(parseRoute("#/projects/p/threads/t"), "q")).toBe(false);
  expect(routeInProject(parseRoute("#/new-thread/p"), "p")).toBe(false);
});

const project = (id: string, overrides: Partial<Pick<Project, "kind" | "state" | "role">> = {}) =>
  ({ id, kind: "project", state: "active", role: "member", ...overrides }) as const;

test("create actions use the current project when the person may write to it, else the Workspace, else the only writable project", () => {
  const workspace = project("ws", { kind: "workspace" });
  expect(defaultCreateProjectId([project("a"), workspace], "a")).toBe("a");
  expect(defaultCreateProjectId([project("a"), workspace])).toBe("ws");
  expect(defaultCreateProjectId([project("a", { role: "viewer" }), workspace], "a")).toBe("ws");
  expect(defaultCreateProjectId([project("a"), project("b", { state: "archived" })], "b")).toBe("a");
  expect(defaultCreateProjectId([project("a"), project("b")])).toBeUndefined();
  expect(defaultCreateProjectId([])).toBeUndefined();
});

test("Go to Work uses the current project, else the Workspace, else the first active project", () => {
  const workspace = project("ws", { kind: "workspace" });
  expect(defaultGoToProjectId([project("a", { role: "viewer" }), workspace], "a")).toBe("a");
  expect(defaultGoToProjectId([project("a"), workspace])).toBe("ws");
  expect(defaultGoToProjectId([project("a"), project("b")], "missing")).toBe("a");
  expect(defaultGoToProjectId([project("a", { state: "archived" })])).toBeUndefined();
});
