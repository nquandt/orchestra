import { expect, test } from "bun:test";
import { parseRoute } from "../src/route.ts";

test("Chats tab and private thread routes round-trip encoded IDs", () => {
  expect(parseRoute("#/projects/project%2Fone/chats")).toEqual({ page: "project", id: "project/one", tab: "chats" });
  expect(parseRoute("#/projects/project%2Fone/lead")).toEqual({ page: "project", id: "project/one", tab: "chats" });
  expect(parseRoute("#/projects/project%2Fone/lead/thread%20one")).toEqual({
    page: "lead-thread", projectId: "project/one", threadId: "thread one",
  });
});
