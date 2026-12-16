import { expect, test } from "bun:test";
import type { Item } from "@orchestra/client-core/types.ts";
import { setupLabel, stepsLabel, transcriptRows } from "../src/lib/detail.ts";

const items: Item[] = [
  { id: "n1", kind: "notice", level: "info", text: "Making the sandbox." },
  { id: "u1", kind: "user_message", text: "Fix the build." },
  { id: "n2", kind: "notice", level: "info", text: "Starting the sandbox." },
  { id: "r1", kind: "reasoning", text: "" },
  { id: "t1", kind: "tool_call", name: "read", status: "completed" },
  { id: "t2", kind: "tool_call", name: "orchestra_lead_delegate", status: "completed" },
  { id: "a1", kind: "assistant_message", text: "Done." },
  { id: "n3", kind: "notice", level: "info", text: "Saved." },
  { id: "t3", kind: "tool_call", name: "edit", status: "running" },
] as unknown as Item[];
const byId = new Map(items.map((item) => [item.id, item]));
const ids = items.map((item) => item.id);
const get = (id: string) => byId.get(id);
const isTask = (item: Extract<Item, { kind: "tool_call" }>) => /lead_delegate$/.test(item.name);

test("setup notices before the agent's first output fold into one row at every level", () => {
  for (const level of ["compact", "detailed", "verbose"] as const) {
    const rows = transcriptRows(ids, get, level, { isTask });
    expect(rows[0]).toEqual({ type: "setup", key: "setup:n1", ids: ["n1", "n2"] });
    expect(rows[1]).toEqual({ type: "item", key: "u1", id: "u1" });
    // A notice after the agent started is a row of its own.
    expect(rows.some((row) => row.type === "item" && row.id === "n3")).toBe(true);
  }
});

test("compact folds each run of steps into one line with its counts; detailed shows each step", () => {
  const compact = transcriptRows(ids, get, "compact", { isTask });
  expect(compact.map((row) => row.key)).toEqual(["setup:n1", "u1", "steps:r1", "a1", "n3", "steps:t3"]);
  expect(compact[2]).toEqual({ type: "steps", key: "steps:r1", ids: ["r1", "t1", "t2"], steps: 1, tasks: 1 });
  const detailed = transcriptRows(ids, get, "detailed", { isTask });
  expect(detailed.map((row) => row.key)).toEqual(["setup:n1", "u1", "r1", "t1", "t2", "a1", "n3", "t3"]);
  expect(transcriptRows(ids, get, "verbose", { isTask })).toEqual(detailed);
});

test("hidden items leave no row, and a missing item is skipped", () => {
  const rows = transcriptRows([...ids, "gone"], get, "detailed", { hidden: (item) => item.kind === "user_message" });
  expect(rows.some((row) => row.key === "u1" || row.key === "gone")).toBe(false);
});

test("the step and setup lines", () => {
  expect(stepsLabel({ steps: 4, tasks: 1 })).toBe("4 steps · 1 task");
  expect(stepsLabel({ steps: 1, tasks: 2 })).toBe("1 step · 2 tasks");
  expect(stepsLabel({ steps: 0, tasks: 0 })).toBe("Thought");
  expect(setupLabel(["Making the sandbox.", "Starting."])).toEqual({ label: "Setup · 2 steps", last: "Starting." });
});
