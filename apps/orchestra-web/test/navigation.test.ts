import { expect, test } from "bun:test";
import { projectIdForRoute } from "../src/navigation.ts";
import { parseRoute } from "../src/route.ts";

test("project context follows project, item, session, and chat routes", () => {
  for (const hash of ["#/projects/p/work", "#/projects/p/work/w", "#/projects/p/sessions/s", "#/projects/p/lead/t"]) {
    expect(projectIdForRoute(parseRoute(hash))).toBe("p");
  }
  expect(projectIdForRoute(parseRoute("#/settings"))).toBeUndefined();
});
