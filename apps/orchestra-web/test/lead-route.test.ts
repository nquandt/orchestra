import { expect, test } from "bun:test";
import { parseRoute } from "../src/route.ts";

test("Lead tab and private thread routes round-trip encoded IDs", () => {
  expect(parseRoute("#/projects/project%2Fone/lead")).toEqual({ page: "project", id: "project/one", tab: "lead" });
  expect(parseRoute("#/projects/project%2Fone/lead/thread%20one")).toEqual({
    page: "lead-thread", projectId: "project/one", threadId: "thread one",
  });
});
