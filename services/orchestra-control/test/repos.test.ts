import { describe, expect, test } from "bun:test";
import type { AvailableRepository, RepositoryCheck, SandApi } from "../src/sand.ts";
import { HttpSandApi, SandApiError } from "../src/sand.ts";
import { MAX_REPOS } from "@orchestra/repo-key";
import { createApp } from "../src/app.ts";
import { DevAuth } from "../src/auth.ts";
import { SqliteDb } from "../src/db.ts";
import { migrate } from "../src/schema.ts";
import { OrchestraStore } from "../src/store.ts";

type ApiResult = { status: number; body: { id?: string; error?: { code: string; message?: string }; repo?: string; baseBranch?: string | null; defaultBranch?: string | null; verified?: boolean; items?: { repo: string; defaultBranch?: string | null; verified?: boolean }[]; login?: string; host?: string | null; repositories?: { key: string; private: boolean; pushedAt: string | null; bound: boolean }[] } | null };
type ApiCall = (method: string, path: string, who: string, body?: unknown) => Promise<ApiResult>;
const apiErrorCode = (result: ApiResult): string | undefined => result.body?.error?.code;

class FakeSandApi implements Pick<SandApi, "checkRepo" | "listRepositories"> {
  readonly calls: { onBehalfOf: string; repo: string }[] = [];
  readonly listCalls: string[] = [];
  failure: unknown = null;
  listFailure: unknown = null;
  readonly repositories: AvailableRepository[] = [{ fullName: "Acme/API", private: true, pushedAt: "2026-01-02T03:04:05Z" }];

  constructor(readonly result: Omit<RepositoryCheck, "repo"> = {
    host: "github.com", login: "ok", reachable: true, defaultBranch: "main",
  }) {}

  async checkRepo(onBehalfOf: string, repo: string): Promise<RepositoryCheck> {
    this.calls.push({ onBehalfOf, repo });
    if (this.failure !== null) throw this.failure;
    return { repo, ...this.result };
  }

  async listRepositories(onBehalfOf: string) {
    this.listCalls.push(onBehalfOf);
    if (this.listFailure !== null) throw this.listFailure;
    return { host: this.result.host, login: this.result.login, repositories: this.repositories };
  }
}

async function environment(sand?: Pick<SandApi, "checkRepo" | "listRepositories">) {
  const db = SqliteDb.open(":memory:");
  await migrate(db);
  const store = new OrchestraStore(db);
  const handle = createApp({ store, auth: new DevAuth(), webConfig: { mode: "dev" }, sand });
  const call: ApiCall = async (method: string, path: string, who: string, body?: unknown) => {
    const response = await handle(new Request(`http://localhost${path}`, {
      method,
      headers: { authorization: `Bearer dev:${who}`, ...(body === undefined ? {} : { "content-type": "application/json" }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }));
    const text = await response.text();
    return { status: response.status, body: text ? JSON.parse(text) : null };
  };
  return { db, store, call };
}

async function project(call: ApiCall, id: string, name: string) {
  const result = await call("POST", "/v1/projects", "alice", { name, clientProjectId: id });
  expect(result.status).toBe(201);
  if (!result.body?.id) throw new Error("project creation did not return an id");
  return result.body.id;
}

describe("project repository bindings", () => {
  test("normalizes remotes, preserves order, scopes access, and audits each change", async () => {
    const e = await environment();
    const projectId = await project(e.call, "one", "Project one");
    const otherProjectId = await project(e.call, "two", "Project two");
    await e.call("PUT", `/v1/projects/${projectId}/members/bob`, "alice", { role: "member" });

    const add = `/v1/projects/${projectId}/repos`;
    expect((await e.call("GET", add, "alice")).body).toEqual({ items: [] });
    const github = await e.call("POST", add, "alice", {
      repo: "https://discarded-user@github.com/acme/api.git",
      baseBranch: "trunk",
    });
    const azure = await e.call("POST", add, "alice", { repo: "https://dev.azure.com/acme/Platform/_git/api" });
    expect(github).toMatchObject({ status: 201, body: { repo: "acme/api", baseBranch: "trunk", position: 0, addedBy: "alice" } });
    expect(azure).toMatchObject({ status: 201, body: { repo: "dev.azure.com/acme/Platform/api", baseBranch: null, position: 1, addedBy: "alice" } });

    const listed = await e.call("GET", add, "bob");
    expect(listed.status).toBe(200);
    expect(listed.body?.items?.map((row) => row.repo)).toEqual(["acme/api", "dev.azure.com/acme/Platform/api"]);
    expect(apiErrorCode(await e.call("POST", add, "bob", { repo: "another/repo" }))).toBe("forbidden");
    expect(apiErrorCode(await e.call("DELETE", `${add}/${encodeURIComponent("acme/api")}`, "bob"))).toBe("forbidden");
    expect(apiErrorCode(await e.call("GET", add, "eve"))).toBe("not_found");
    expect(apiErrorCode(await e.call("POST", add, "alice", { repo: "acme/api" }))).toBe("conflict");

    const otherRepos = `/v1/projects/${otherProjectId}/repos`;
    await e.call("POST", otherRepos, "alice", { repo: "other/repo" });
    expect(apiErrorCode(await e.call("DELETE", `${add}/${encodeURIComponent("other/repo")}`, "alice"))).toBe("not_found");
    expect((await e.call("DELETE", `${add}/${encodeURIComponent("dev.azure.com/acme/Platform/api")}`, "alice")).status).toBe(204);

    const rows = await e.db.all<{ repo_key: string; added_by: string }>("SELECT repo_key, added_by FROM project_repos WHERE project_id = ? ORDER BY position", projectId);
    expect(rows).toEqual([{ repo_key: "acme/api", added_by: "alice" }]);
    const audit = await e.store.auditOf(projectId);
    expect(audit.filter((row) => row.action === "repo.bound")).toHaveLength(2);
    expect(audit.filter((row) => row.action === "repo.removed")).toHaveLength(1);
    expect(JSON.stringify(audit)).not.toContain("discarded-user");
    await e.db.close();
  });

  test("add rejects a missing Git login without storing the repository", async () => {
    const sand = new FakeSandApi({ host: "github.com", login: "missing", reachable: false, defaultBranch: null });
    const e = await environment(sand);
    const projectId = await project(e.call, "missing-login", "Missing login");
    const result = await e.call("POST", `/v1/projects/${projectId}/repos`, "alice", { repo: "https://github.com/acme/api.git" });
    expect(result.status).toBe(409);
    expect(result.body?.error?.code).toBe("git_login_missing");
    expect(result.body?.error?.message).toContain("Sign in to the Git host in Sand");
    expect(sand.calls).toEqual([{ onBehalfOf: "alice", repo: "acme/api" }]);
    expect(await e.db.get("SELECT repo_key FROM project_repos WHERE project_id = ?", projectId)).toBeNull();
    await e.db.close();
  });

  test("add rejects an inaccessible repository without storing it", async () => {
    const sand = new FakeSandApi({ host: "github.com", login: "ok", reachable: false, defaultBranch: null });
    const e = await environment(sand);
    const projectId = await project(e.call, "unreachable", "Unreachable");
    const result = await e.call("POST", `/v1/projects/${projectId}/repos`, "alice", { repo: "acme/api" });
    expect(result).toMatchObject({ status: 422, body: { error: { code: "repo_unreachable" } } });
    expect(await e.db.get("SELECT repo_key FROM project_repos WHERE project_id = ?", projectId)).toBeNull();
    await e.db.close();
  });

  test("add returns host_unavailable and stores nothing when Sand cannot check", async () => {
    const sand = new FakeSandApi();
    sand.failure = new SandApiError(502, "host_unavailable", "the Git host is unavailable");
    const e = await environment(sand);
    const projectId = await project(e.call, "host-error", "Host error");
    const result = await e.call("POST", `/v1/projects/${projectId}/repos`, "alice", { repo: "acme/api" });
    expect(result).toMatchObject({ status: 502, body: { error: { code: "host_unavailable" } } });
    expect(await e.db.get("SELECT repo_key FROM project_repos WHERE project_id = ?", projectId)).toBeNull();
    await e.db.close();
  });

  test("add stores the checked default branch while preserving the person's override", async () => {
    const sand = new FakeSandApi({ host: "github.com", login: "ok", reachable: true, defaultBranch: "main" });
    const e = await environment(sand);
    const projectId = await project(e.call, "verified", "Verified");
    const result = await e.call("POST", `/v1/projects/${projectId}/repos`, "alice", { repo: "acme/api", baseBranch: "release" });
    expect(result).toMatchObject({
      status: 201,
      body: { repo: "acme/api", baseBranch: "release", defaultBranch: "main", verified: true },
    });
    expect(await e.db.get("SELECT base_branch, default_branch, verified FROM project_repos WHERE project_id = ?", projectId))
      .toEqual({ base_branch: "release", default_branch: "main", verified: 1 });
    expect((await e.call("GET", `/v1/projects/${projectId}/repos`, "alice")).body?.items?.[0])
      .toMatchObject({ defaultBranch: "main", verified: true });
    await e.db.close();
  });

  test("without a Sand connection, add stores an unverified repository", async () => {
    const e = await environment();
    const projectId = await project(e.call, "unverified", "Unverified");
    const result = await e.call("POST", `/v1/projects/${projectId}/repos`, "alice", { repo: "acme/api" });
    expect(result).toMatchObject({ status: 201, body: { defaultBranch: null, verified: false } });
    expect(await e.db.get("SELECT default_branch, verified FROM project_repos WHERE project_id = ?", projectId))
      .toEqual({ default_branch: null, verified: 0 });
    await e.db.close();
  });

  test("rejects malformed repository input and caps each project at Sand's repository limit", async () => {
    const e = await environment();
    const projectId = await project(e.call, "limit", "Limit project");
    const path = `/v1/projects/${projectId}/repos`;
    expect(apiErrorCode(await e.call("POST", path, "alice", { repo: "https://github.com/owner" }))).toBe("invalid_input");
    expect(apiErrorCode(await e.call("POST", path, "alice", { repo: "owner/repo", extra: true }))).toBe("invalid_input");
    for (let index = 0; index < MAX_REPOS; index++) {
      expect((await e.call("POST", path, "alice", { repo: `owner/repo-${index}` })).status).toBe(201);
    }
    expect(apiErrorCode(await e.call("POST", path, "alice", { repo: "owner/overflow" }))).toBe("limit_reached");
    expect((await e.call("GET", path, "alice")).body?.items).toHaveLength(MAX_REPOS);
    await e.db.close();
  });
  test("available repositories are owner-only, on-behalf-of, and mark bound keys case-insensitively", async () => {
    const sand = new FakeSandApi();
    const e = await environment(sand);
    const id = await project(e.call, "available", "Available");
    const path = `/v1/projects/${id}/repos/available`;
    await e.call("POST", `/v1/projects/${id}/repos`, "alice", { repo: "acme/api" });
    await e.call("PUT", `/v1/projects/${id}/members/bob`, "alice", { role: "member" });
    expect(apiErrorCode(await e.call("GET", path, "bob"))).toBe("forbidden");
    expect(sand.listCalls).toEqual([]);
    expect(await e.call("GET", path, "alice")).toMatchObject({
      status: 200,
      body: { login: "ok", host: "github.com", repositories: [{ key: "Acme/API", private: true, pushedAt: "2026-01-02T03:04:05Z", bound: true }] },
    });
    expect(sand.listCalls).toEqual(["alice"]);
    await e.db.close();
  });

  test("available repositories requires Sand and sanitizes forbidden and other failures", async () => {
    const withoutSand = await environment();
    const id = await project(withoutSand.call, "no-sand", "No Sand");
    expect(await withoutSand.call("GET", `/v1/projects/${id}/repos/available`, "alice"))
      .toMatchObject({ status: 503, body: { error: { code: "unavailable" } } });
    await withoutSand.db.close();

    for (const [status, code] of [[403, "forbidden"], [409, "host_unavailable"], [502, "host_unavailable"]] as const) {
      const sand = new FakeSandApi();
      sand.listFailure = new SandApiError(status, "secret-bearing-internal-code", "token=do-not-leak");
      const e = await environment(sand);
      const projectId = await project(e.call, `sand-${status}`, `Sand ${status}`);
      const result = await e.call("GET", `/v1/projects/${projectId}/repos/available`, "alice");
      expect(result).toMatchObject({ status: status === 403 ? 403 : 502, body: { error: { code } } });
      expect(JSON.stringify(result)).not.toContain("token");
      expect(sand.listCalls).toEqual(["alice"]);
      await e.db.close();
    }
  });

  test("Sand repository list validates the known fields, ignores new fields and uses caller identity", async () => {
    let captured: RequestInit | undefined;
    let response: unknown = { host: "github.com", login: "ok", repositories: [{ fullName: "acme/api", private: false, pushedAt: null }] };
    const api = new HttpSandApi({
      baseUrl: "https://sand.invalid", tokenProvider: { getToken: async () => "secret" },
      fetch: async (_url, init) => {
        captured = init;
        return Response.json(response);
      },
    });
    expect(await api.listRepositories("alice")).toEqual({
      host: "github.com", login: "ok", repositories: [{ fullName: "acme/api", private: false, pushedAt: null }],
    });
    expect(new Headers(captured?.headers).get("x-sand-on-behalf-of")).toBe("alice");
    for (const malformed of [null, {}, { host: "", login: "ok", repositories: [] },
      { host: "github.com", login: "ok", repositories: [{ fullName: "x/y", private: "false", pushedAt: null }] },
      { host: "github.com", login: "ok", repositories: [{ fullName: "x/y", private: false, pushedAt: "not-a-date" }] }]) {
      response = malformed;
      await expect(api.listRepositories("alice")).rejects.toThrow("invalid repository list");
    }
    // A newer Sand adds fields (0.32.0: `outsideList`). They are ignored, and only the known fields go to the caller.
    response = {
      host: "github.com", login: "ok", list: { read: ["acme/*"] },
      repositories: [{ fullName: "acme/api", private: true, pushedAt: "2026-12-01T00:00:00Z", outsideList: true, extra: "x" }],
    };
    expect(await api.listRepositories("alice")).toEqual({
      host: "github.com", login: "ok", repositories: [{ fullName: "acme/api", private: true, pushedAt: "2026-12-01T00:00:00Z" }],
    });
  });
});
