import { expect, test } from "bun:test";
import { PROJECT_TABS, WORK_STATE_LABELS, workCauseText } from "../src/project-tabs.tsx";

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

test("work item causes show in words; an unknown cause shows with spaces", () => {
  expect(workCauseText("person_promoted")).toBe("promoted by a person");
  // Old rows have lead_promoted also for a promote by a person.
  expect(workCauseText("lead_promoted")).toBe("promoted for a lead or by a person");
  expect(workCauseText("session_promoted")).toBe("promoted by a session");
  expect(workCauseText("claimed")).toBe("claimed by a session");
  expect(workCauseText("review_failed")).toBe("returned after review");
  expect(workCauseText("some_new_cause")).toBe("some new cause");
});
