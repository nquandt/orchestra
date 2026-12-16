import { expect, test } from "bun:test";
import { parseRoute } from "../src/route.ts";

test("Threads tab and thread routes round-trip encoded IDs, also from the old chat hashes", () => {
  expect(parseRoute("#/projects/project%2Fone/threads")).toEqual({ page: "project", id: "project/one", tab: "threads" });
  expect(parseRoute("#/projects/project%2Fone/chats")).toEqual({ page: "project", id: "project/one", tab: "threads" });
  expect(parseRoute("#/projects/project%2Fone/lead")).toEqual({ page: "project", id: "project/one", tab: "threads" });
  expect(parseRoute("#/projects/project%2Fone/threads/thread%20one")).toEqual({
    page: "thread", projectId: "project/one", threadId: "thread one",
  });
  expect(parseRoute("#/projects/project%2Fone/lead/thread%20one")).toEqual({
    page: "thread", projectId: "project/one", threadId: "thread one",
  });
});
