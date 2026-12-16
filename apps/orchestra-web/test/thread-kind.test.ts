import { expect, test } from "bun:test";
import { LeadThreadCreateBody } from "@orchestra/orchestra-contract";
import { parseRoute } from "../src/route.ts";
import { canStartWorkThread, threadKindLabel, threadWorkItemHref, workThreadInput } from "../src/thread-kind.ts";

test("the kind label: Quick for a thread with no work item, Work for a thread bound to one", () => {
  expect(threadKindLabel({ kind: "quick" })).toBe("Quick");
  expect(threadKindLabel({ kind: "work" })).toBe("Work");
});

test("a work thread links its work item; a quick thread links none", () => {
  const href = threadWorkItemHref({ kind: "work", projectId: "p 1", workItemId: "wi/2" });
  expect(href).toBe("#/projects/p%201/work/wi%2F2");
  expect(parseRoute(href!)).toEqual({ page: "item", projectId: "p 1", itemId: "wi/2" });
  expect(threadWorkItemHref({ kind: "quick", projectId: "p", workItemId: null })).toBeNull();
});

test("a work thread starts from a proposed or ready item only", () => {
  expect(canStartWorkThread({ state: "proposed" })).toBe(true);
  expect(canStartWorkThread({ state: "ready" })).toBe(true);
  for (const state of ["in_work", "in_review", "done", "cancelled"] as const) expect(canStartWorkThread({ state })).toBe(false);
});

test("Start a thread about this makes a valid work thread call with the item's title and brief", () => {
  const input = workThreadInput({ id: "wi_1", title: "Fix the parser", description: "  The retry loses the cursor.  " }, "client-thread-0001");
  expect(LeadThreadCreateBody.parse(input)).toEqual({
    clientThreadId: "client-thread-0001", title: "Fix the parser", workItemId: "wi_1",
    prompt: "Let's talk about this work item: Fix the parser\n\nIts brief:\nThe retry loses the cursor.",
  });
  const bare = workThreadInput({ id: "wi_2", title: "No brief", description: "" }, "client-thread-0002");
  expect(bare.prompt).toBe("Let's talk about this work item: No brief");
  const long = workThreadInput({ id: "wi_3", title: "Long", description: "x".repeat(20_000) }, "client-thread-0003");
  expect(LeadThreadCreateBody.safeParse(long).success).toBe(true);
});
