import { expect, test } from "bun:test";
import { PROJECT_TABS, WORK_STATE_LABELS } from "../src/project-tabs.tsx";

test("project tabs expose the page plug-in points in product order", () => {
  expect(PROJECT_TABS.map(({ id, label }) => [id, label])).toEqual([
    ["overview", "Overview"],
    ["lead", "Lead"],
    ["work", "Work"],
    ["sessions", "Sessions"],
    ["leads", "Leads"],
    ["settings", "Settings"],
  ]);
});

test("work item states use product names without changing their API keys", () => {
  expect(WORK_STATE_LABELS).toEqual({
    proposed: "Proposed",
    ready: "Ready",
    in_work: "In progress",
    in_review: "In review",
    done: "Done",
    cancelled: "Cancelled",
  });
});
