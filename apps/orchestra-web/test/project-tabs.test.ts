import { expect, test } from "bun:test";
import { latestAgentMessage, personLabel, projectMemberLabel, PROJECT_TABS, requesterLabel, WORK_STATE_LABELS, workCardPullRequests, workCauseText } from "../src/project-tabs.tsx";
import type { Member, WorkSubmission } from "@orchestra/orchestra-contract";
import type { Item } from "@orchestra/client-core/types.ts";

test("projects expose Overview, Threads, Work, and Settings in sidebar order", () => {
  expect(PROJECT_TABS.map(({ id, label }) => [id, label])).toEqual([
    ["overview", "Overview"],
    ["threads", "Threads"],
    ["work", "Work"],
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

test("work cards show only pull requests attached to their submission", () => {
  const pullRequests: NonNullable<WorkSubmission["pullRequests"]> = [
    { url: "https://github.com/acme/api/pull/7", repository: "acme/api", number: 7, head: null, base: null, draft: null },
  ];
  expect(workCardPullRequests({ kind: "report", ref: "session", submittedAt: "2026-12-14T10:00:00.000Z", branch: { prefix: "work/", repositories: ["acme/api", "acme/web"] }, pullRequests })).toEqual(pullRequests);
  expect(workCardPullRequests({ kind: "report", ref: "session", submittedAt: "2026-12-14T10:00:00.000Z", branch: { prefix: "work/", repositories: ["acme/api"] }, pullRequests: [] })).toEqual([]);
  expect(workCardPullRequests(null)).toEqual([]);
});

test("members and requesters show names when known without exposing opaque ids", () => {
  const member = (overrides: Partial<Member> = {}): Member => ({ userId: "opaque-id", role: "member", login: null, you: false, creator: false, addedAt: "2026-12-14T10:00:00.000Z", ...overrides });
  expect(projectMemberLabel(member())).toBe("Orchestra service");
  expect(projectMemberLabel(member({ login: "alex@example.test" }))).toBe("alex@example.test");
  expect(requesterLabel("opaque-id", [member({ login: "alex@example.test" })])).toBe("alex@example.test");
  expect(requesterLabel("unknown-id", [])).toBe("a service");
  expect(requesterLabel("opaque-id", [member()])).toBe("a service");
});

test("collapsed session preview chooses the latest agent message, not a thought", () => {
  const items: Item[] = [
    { kind: "assistant_message", id: "first", text: "Earlier result" },
    { kind: "reasoning", id: "thought", text: "Private thought" },
    { kind: "assistant_message", id: "last", text: "Final result" },
  ];
  expect(latestAgentMessage(items)).toEqual({ id: "last", text: "Final result" });
  expect(latestAgentMessage([{ kind: "reasoning", id: "thought", text: "Private thought" }])).toBeNull();
});

test("a person shows as you, as a sign-in name, or as a short id with the full id kept", () => {
  const members = [
    { userId: "me-id", login: "me@example.com", you: true },
    { userId: "bob-id", login: "bob@example.com", you: false },
    { userId: "8a25318e-f742-4c1d-9a51-0123456789ab", login: null, you: false },
  ];
  expect(personLabel("me-id", members)).toEqual({ text: "you", full: "me-id" });
  expect(personLabel("bob-id", members)).toEqual({ text: "bob@example.com", full: "bob-id" });
  expect(personLabel("8a25318e-f742-4c1d-9a51-0123456789ab", members)).toEqual({ text: "8a25318e…", full: "8a25318e-f742-4c1d-9a51-0123456789ab" });
  expect(personLabel("unknown-person-id", [])).toEqual({ text: "unknown-…", full: "unknown-person-id" });
  expect(personLabel("alice", [])).toEqual({ text: "alice", full: "alice" });
});
