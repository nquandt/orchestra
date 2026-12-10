import { expect, test } from "bun:test";
import type { SessionSummary } from "@orchestra/client-core/types.ts";
import { groupOrchestraSessions } from "../src/session-groups.ts";

function session(id: string, updatedAt: number, status: SessionSummary["status"] = "idle"): SessionSummary {
  return {
    id,
    title: id,
    project: { id: "sand-project", name: "Sand project", kind: "shared" },
    repos: [],
    harness: "omp",
    harnessLabel: "OMP",
    backend: { id: "azure", kind: "azure", label: "Azure", state: "online" },
    mode: "chat",
    status,
    attention: "none",
    unread: false,
    createdAt: updatedAt - 100,
    updatedAt,
    ...(status === "archived" ? { archivedAt: updatedAt } : {}),
    capabilities: [],
    config: {},
  };
}

test("Orchestra groups use project labels, preserve empty projects, and retain unlisted labels", () => {
  const grouped = groupOrchestraSessions([
    { projectId: "active-1", sessions: [session("listed-session", 20)] },
    { projectId: "deleted-project", sessions: [session("orphan-session", 10)] },
    { projectId: "active-1", sessions: [session("ended-session", 5, "archived")] },
  ], [
    { id: "active-1", name: "Project One" },
    { id: "active-empty", name: "Project Empty" },
  ]);

  expect(grouped.groups.map(({ key, label }) => ({ key, label }))).toEqual([
    { key: "active-1", label: "Project One" },
    { key: "deleted-project", label: "deleted-project" },
    { key: "active-empty", label: "Project Empty" },
  ]);
  expect(grouped.groups[0]?.sessions.map(({ id }) => id)).toEqual(["listed-session"]);
  expect(grouped.groups[1]?.sessions.map(({ id }) => id)).toEqual(["orphan-session"]);
  expect(grouped.groups[2]?.sessions).toEqual([]);
  expect(grouped.ended.map(({ id }) => id)).toEqual(["ended-session"]);
});
