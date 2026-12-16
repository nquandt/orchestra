import { expect, test } from "bun:test";
import type { NeedsYouCard, Project } from "@orchestra/orchestra-contract";
import {
  firstNameFromLogin, lastUsedProjectId, moveHighlight, overviewStartProjectId, recentThreads, repoCountText, repoSummary, slashRowCount, slashState,
  startProjectId, waitingThreads, writableProjects,
} from "../src/start-page-model.ts";

const project = (id: string, overrides: Partial<Pick<Project, "name" | "kind" | "state" | "role">> = {}) =>
  ({ id, name: id, kind: "project", state: "active", role: "member", ...overrides }) as const;
const workspace = project("ws", { kind: "workspace", name: "personal" });

test("only active projects with write access can start a thread", () => {
  expect(writableProjects([project("a"), project("b", { role: "viewer" }), project("c", { state: "archived" }), workspace]).map((p) => p.id)).toEqual(["a", "ws"]);
});

test("the last used project is the project of the person's newest own thread", () => {
  const threads = [
    { projectId: "a", ownerUserId: "me", createdAt: "2026-12-01T00:00:00.000Z" },
    { projectId: "b", ownerUserId: "me", createdAt: "2026-12-03T00:00:00.000Z" },
    { projectId: "c", ownerUserId: "other", createdAt: "2026-12-09T00:00:00.000Z" },
    { projectId: "d", ownerUserId: "me", createdAt: "not a time" },
  ];
  expect(lastUsedProjectId(threads, "me")).toBe("b");
  expect(lastUsedProjectId([], "me")).toBeUndefined();
});

test("the composer starts with the route project, else the last used project, else the Workspace, else the only writable project", () => {
  const projects = [project("a"), project("b"), workspace, project("ro", { role: "viewer" })];
  expect(startProjectId(projects, "a", "b")).toBe("a");
  expect(startProjectId(projects, undefined, "b")).toBe("b");
  expect(startProjectId(projects, "ro", "missing")).toBe("ws");
  expect(startProjectId(projects)).toBe("ws");
  expect(startProjectId([project("a")])).toBe("a");
  expect(startProjectId([project("a"), project("b")])).toBeUndefined();
  expect(startProjectId([])).toBeUndefined();
});

const question = (threadId: string, since: string, overrides: Partial<Extract<NeedsYouCard, { kind: "lead_question" }>> = {}): NeedsYouCard => ({
  kind: "lead_question", projectId: "p", itemId: "i", title: `Thread ${threadId}`, threadId, delegationId: null,
  sessionId: `s-${threadId}-${since}`, requestKind: "question", since, ...overrides,
});

test("Waiting for you has one row per thread with a lead question, the longest wait first", () => {
  const cards: NeedsYouCard[] = [
    question("t1", "2026-12-15T10:05:00.000Z"),
    question("t2", "2026-12-15T10:00:00.000Z", { delegationId: "d1", requestKind: "permission" }),
    question("t1", "2026-12-15T09:00:00.000Z", { requestKind: "plan" }),
    { kind: "sand_grant", projectId: "p", itemId: "i", title: "Grant", sessionId: "s", since: "2026-12-15T08:00:00.000Z" } as unknown as NeedsYouCard,
    question("t3", "2026-12-15T08:00:00.000Z"),
  ];
  const rows = waitingThreads(cards, new Set(["t3"]));
  expect(rows.map((row) => [row.threadId, row.requestKind, row.child])).toEqual([["t1", "plan", false], ["t2", "permission", true]]);
});

test("Recent lists open threads that do not wait for the person, the last active first", () => {
  const threads = [
    { id: "a", state: "open", lastActivityAt: "2026-12-15T09:00:00.000Z" },
    { id: "b", state: "archived", lastActivityAt: "2026-12-15T12:00:00.000Z" },
    { id: "c", state: "starting", lastActivityAt: "2026-12-15T11:00:00.000Z" },
    { id: "d", state: "open", lastActivityAt: "2026-12-15T10:00:00.000Z" },
    { id: "e", state: "open", lastActivityAt: "2026-12-15T08:00:00.000Z" },
  ] as const;
  expect(recentThreads(threads, new Set(["d"])).map((thread) => thread.id)).toEqual(["c", "a", "e"]);
  expect(recentThreads(threads, new Set(), 2).map((thread) => thread.id)).toEqual(["c", "d"]);
});

test("the repo line shows one base branch, a mixed one, or none, and the repo count", () => {
  expect(repoSummary([{ baseBranch: "main", defaultBranch: "main" }, { baseBranch: null, defaultBranch: "main" }])).toEqual({ baseBranch: "main", count: 2 });
  expect(repoSummary([{ baseBranch: "main", defaultBranch: null }, { baseBranch: "dev", defaultBranch: null }])).toEqual({ baseBranch: "mixed", count: 2 });
  expect(repoSummary([{ baseBranch: null, defaultBranch: null }])).toEqual({ baseBranch: null, count: 1 });
  expect(repoSummary([])).toEqual({ baseBranch: null, count: 0 });
  expect([0, 1, 7].map(repoCountText)).toEqual(["No repos", "1 repo", "7 repos"]);
});

test("the greeting uses the first login name when present", () => {
  expect(firstNameFromLogin("Mira Chen")).toBe("Mira");
  expect(firstNameFromLogin("mira.chen")).toBe("Mira");
  expect(firstNameFromLogin(null)).toBeNull();
  expect(firstNameFromLogin("1234")).toBeNull();
  expect(firstNameFromLogin("mira.chen@example.com")).toBe("Mira");
  expect(firstNameFromLogin("mirachen@example.com")).toBeNull();
});


const models = [{ id: "anthropic/opus", provider: "anthropic", label: "Opus" }, { id: "openai/gpt", provider: "openai", label: "GPT" }];
const context = { projects: [project("web", { name: "Web app" }), workspace], models };

test("a slash at the start lists the commands that work here", () => {
  expect(slashState("/", context)).toEqual({ kind: "commands", items: [
    { name: "/new", text: "Start over with an empty thread" },
    { name: "/project", text: "Pick the project" },
    { name: "/model", text: "Change the model of your lead" },
    { name: "/rename", text: "Name the thread" },
  ] });
  expect(slashState("/PR", context)).toMatchObject({ kind: "commands", items: [{ name: "/project" }] });
  // No model to set: no /model.
  expect(slashState("/m", { ...context, models: null })).toBeNull();
  expect(slashState("/", { ...context, models: [] })).toMatchObject({ kind: "commands", items: [{ name: "/new" }, { name: "/project" }, { name: "/rename" }] });
});

test("a draft is a message when it does not start with a known command or has a second line", () => {
  expect(slashState("", context)).toBeNull();
  expect(slashState("fix /project", context)).toBeNull();
  expect(slashState("/zzz", context)).toBeNull();
  expect(slashState("/zzz text", context)).toBeNull();
  expect(slashState("/project\nmore", context)).toBeNull();
  expect(slashState("/usr/bin is slow", context)).toBeNull();
});

test("a command with an argument lists projects or models, or names the thread", () => {
  expect(slashState("/project ", context)).toEqual({ kind: "projects", items: context.projects });
  expect(slashState("/project work", context)).toEqual({ kind: "projects", items: [workspace] });
  expect(slashState("/model gp", context)).toEqual({ kind: "models", items: [models[1]!] });
  expect(slashState("/model anthropic", context)).toEqual({ kind: "models", items: [models[0]!] });
  expect(slashState("/rename  Ship the start page ", context)).toEqual({ kind: "rename", title: "Ship the start page" });
  expect(slashState("/new ", context)).toMatchObject({ kind: "commands", items: [{ name: "/new" }] });
  expect(slashRowCount({ kind: "rename", title: "" })).toBe(1);
  expect(slashRowCount({ kind: "models", items: models })).toBe(2);
});

test("the arrow keys wrap around the popover rows", () => {
  expect(moveHighlight(0, 3, 1)).toBe(1);
  expect(moveHighlight(2, 3, 1)).toBe(0);
  expect(moveHighlight(0, 3, -1)).toBe(2);
  expect(moveHighlight(0, 0, 1)).toBe(0);
});

test("the start page Overview opens the last used project, else the Workspace, else the first active project", () => {
  const web = project("web");
  const old = project("old", { state: "archived" });
  expect(overviewStartProjectId([web, workspace], "web")).toBe("web");
  expect(overviewStartProjectId([web, workspace, old], "old")).toBe("ws");
  expect(overviewStartProjectId([web, workspace])).toBe("ws");
  expect(overviewStartProjectId([web])).toBe("web");
  expect(overviewStartProjectId([old])).toBeUndefined();
});
