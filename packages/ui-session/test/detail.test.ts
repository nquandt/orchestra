import { expect, test } from "bun:test";
import type { Item } from "@orchestra/client-core/types.ts";
import { setupSummary, stepsLabel, transcriptRows } from "../src/lib/detail.ts";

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
  expect(setupSummary([{ text: "Making the sandbox.", level: "info" }, { text: "Starting.", level: "info" }]))
    .toEqual({ label: "Setup · 2 steps", last: "Starting.", failed: 0, warnings: 0, tone: "ok", problem: null });
  expect(setupSummary([{ text: "Starting.", level: "info" }]).label).toBe("Setup · 1 step");
});

// A setup that failed: Sand records the failed clone as an error notice before the agent's first output.
const failedSetup: Item[] = [
  { id: "s1", kind: "notice", level: "info", text: "Making the sandbox." },
  { id: "s2", kind: "notice", level: "error", text: "The clone of acme/web failed: Could not resolve host" },
  { id: "s3", kind: "notice", level: "warn", text: "The package feed is slow." },
  { id: "s4", kind: "notice", level: "info", text: "Starting the agent." },
  { id: "u1", kind: "user_message", text: "Fix the build." },
  { id: "a1", kind: "assistant_message", text: "On it." },
  { id: "e1", kind: "notice", level: "error", text: "The prompt failed: boom" },
] as unknown as Item[];
const failedById = new Map(failedSetup.map((item) => [item.id, item]));

test("warn and error notices before the agent's first output join the setup row; a later error stays its own row", () => {
  for (const level of ["compact", "detailed", "verbose"] as const) {
    const rows = transcriptRows(failedSetup.map((item) => item.id), (id) => failedById.get(id), level);
    expect(rows.map((row) => row.key)).toEqual(["setup:s1", "u1", "a1", "e1"]);
    expect(rows[0]).toEqual({ type: "setup", key: "setup:s1", ids: ["s1", "s2", "s3", "s4"] });
  }
});

test("the setup line counts failed steps and warnings and keeps the failed message", () => {
  const steps = failedSetup.slice(0, 4).map((item) => item as Extract<Item, { kind: "notice" }>);
  const summary = setupSummary(steps);
  expect(summary).toEqual({
    label: "Setup · 4 steps · 1 failed · 1 warning",
    last: "Starting the agent.",
    failed: 1,
    warnings: 1,
    tone: "danger",
    problem: { text: "The clone of acme/web failed: Could not resolve host", tone: "danger" },
  });
  // Eight steps, one failed: the line of the defect report.
  const eight = [...Array.from({ length: 7 }, (_, i) => ({ text: `Step ${i}.`, level: "info" as const })), { text: "The clone failed.", level: "error" as const }];
  expect(setupSummary(eight).label).toBe("Setup · 8 steps · 1 failed");
  // A warning only: the warn tone, and its message as the problem.
  expect(setupSummary([{ text: "Slow feed.", level: "warn" }, { text: "Ready.", level: "info" }]))
    .toMatchObject({ label: "Setup · 2 steps · 1 warning", tone: "warn", problem: { text: "Slow feed.", tone: "warn" } });
  // Two failures: the last one is the line under the row.
  expect(setupSummary([{ text: "A failed.", level: "error" }, { text: "B failed.", level: "error" }]))
    .toMatchObject({ label: "Setup · 2 steps · 2 failed", failed: 2, problem: { text: "B failed.", tone: "danger" } });
});
