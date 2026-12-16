import { expect, test } from "bun:test";
import { EntraAuth, OrchestraApi, type Auth } from "../src/api.ts";
import type { EntraSignIn } from "@orchestra/client-core/signin.ts";

test("project repository calls use project routes and encode Azure keys as one path value", async () => {
  const originalFetch = globalThis.fetch;
  const requests: { url: string; method: string; body: string | undefined }[] = [];
  const auth: Auth = {
    mode: "dev",
    signedIn: true,
    sandApiUrl: null,
    sandWebUrl: null,
    sandSessionConfigured: false,
    token: async () => "dev:test",
    silentSandToken: async () => null,
    sandToken: async () => null,
    connectSand: async () => {},
    start: async () => {},
    signOut: () => {},
  };
  globalThis.fetch = async (input, init) => {
    requests.push({
      url: typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url,
      method: init?.method ?? "GET",
      body: typeof init?.body === "string" ? init.body : undefined,
    });
    if (init?.method === "GET") return (typeof input === "string" && input.endsWith("/available"))
      ? Response.json({ login: "ok", host: "github.com", repositories: [{ key: "owner/repo", private: true, pushedAt: null, bound: false }] })
      : Response.json({ items: [] });
    if (init?.method === "DELETE") return new Response(null, { status: 204 });
    return Response.json({ repo: "owner/name", baseBranch: "trunk", defaultBranch: "main", verified: true, position: 0, addedBy: "alice", addedAt: "2026-11-28T00:00:00.000Z" }, { status: 201 });
  };
  try {
    const api = new OrchestraApi(auth, () => {});
    expect(await api.repositories("prj_1")).toEqual([]);
    expect(await api.availableRepositories("prj_1")).toEqual({
      login: "ok", host: "github.com", repositories: [{ key: "owner/repo", private: true, pushedAt: null, bound: false }],
    });
    await api.addRepository("prj_1", "owner/name", "trunk");
    await api.addRepository("prj_1", "https://dev.azure.com/acme/Platform/_git/api");
    await api.removeRepository("prj_1", "dev.azure.com/acme/Platform/api");
    expect(requests).toEqual([
      { url: "/v1/projects/prj_1/repos", method: "GET", body: undefined },
      { url: "/v1/projects/prj_1/repos/available", method: "GET", body: undefined },
      { url: "/v1/projects/prj_1/repos", method: "POST", body: JSON.stringify({ repo: "owner/name", baseBranch: "trunk" }) },
      { url: "/v1/projects/prj_1/repos", method: "POST", body: JSON.stringify({ repo: "https://dev.azure.com/acme/Platform/_git/api" }) },
      { url: "/v1/projects/prj_1/repos/dev.azure.com%2Facme%2FPlatform%2Fapi", method: "DELETE", body: undefined },
    ]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("project sessions create work first, use the delegated token, then link the labeled session", async () => {
  const originalFetch = globalThis.fetch;
  const requests: { url: string; authorization: string | null; body: string }[] = [];
  const auth: Auth = {
    mode: "entra",
    signedIn: true,
    sandApiUrl: "https://sand.example.test",
    sandWebUrl: null,
    sandSessionConfigured: true,
    token: async () => "orchestra-service-token",
    silentSandToken: async () => "person-delegated-token",
    sandToken: async () => "person-delegated-token",
    connectSand: async () => {},
    start: async () => {},
    signOut: () => {},
  };
  globalThis.fetch = async (input, init) => {
    const request = input instanceof Request ? input : new Request(new URL(String(input), "https://orchestra.example.test"), init);
    const url = new URL(request.url);
    requests.push({ url: request.url, authorization: request.headers.get("authorization"), body: await request.clone().text() });
    if (url.pathname.endsWith("/sessions/work-item")) return Response.json({ id: "work-auto", state: "in_work" }, { status: 201 });
    if (url.pathname === "/v1/sessions") return Response.json({ session: { id: "sand-session-1" } }, { status: 201 });
    if (url.pathname.endsWith("/sessions/link")) return Response.json({ id: "work-auto", state: "in_work" });
    return Response.json({ items: [] });
  };
  try {
    const api = new OrchestraApi(auth, () => {});
    const id = await api.createProjectSession("project/1", "azure-west", "Update the API", "openai/gpt-5.1", [
      { repo: "acme/first", baseBranch: "trunk", defaultBranch: "main", verified: true, position: 0, addedBy: "alice", addedAt: "2026-11-28T00:00:00.000Z" },
      { repo: "acme/second", baseBranch: null, defaultBranch: "main", verified: true, position: 1, addedBy: "alice", addedAt: "2026-11-28T00:00:00.000Z" },
    ], "auto", undefined, "client-item-1", "orchestra-worker");

    expect(id).toBe("sand-session-1");
    expect(requests).toHaveLength(3);
    expect(requests[0]?.url).toContain("/v1/projects/project%2F1/sessions/work-item");
    expect(requests[0]?.authorization).toBe("Bearer orchestra-service-token");
    expect(JSON.parse(requests[0]!.body)).toEqual({ prompt: "Update the API", sandboxName: "orchestra-worker", clientItemId: "client-item-1" });
    expect(requests[1]?.url).toBe("https://sand.example.test/v1/sessions");
    expect(requests[1]?.authorization).toBe("Bearer person-delegated-token");
    expect(JSON.parse(requests[1]!.body)).toMatchObject({
      backend: "azure-west",
      harness: "omp",
      sandbox: { new: { name: "orchestra-worker" } },
      prompt: "Update the API",
      model: "openai/gpt-5.1",
      labels: { "orchestra.project": "project/1", "orchestra.work": "work-auto" },
      repos: [{ repo: "acme/first", baseBranch: "trunk" }, { repo: "acme/second" }],
      approvalMode: "auto",
    });
    expect(requests[2]?.url).toContain("/v1/projects/project%2F1/sessions/link");
    expect(requests[2]?.authorization).toBe("Bearer orchestra-service-token");
    expect(JSON.parse(requests[2]!.body)).toEqual({ sessionId: "sand-session-1", sandboxName: "orchestra-worker", workItemId: "work-auto", clientItemId: "client-item-1" });
    expect(await api.createProjectSession("project/empty", "azure-west", "Try an empty sandbox", undefined, [])).toBe("sand-session-1");
    const emptyWork = JSON.parse(requests[3]!.body);
    expect(emptyWork.prompt).toBe("Try an empty sandbox");
    expect(requests[4]?.authorization).toBe("Bearer person-delegated-token");
    expect(JSON.parse(requests[4]!.body)).toMatchObject({
      sandbox: { new: { name: emptyWork.sandboxName } },
      labels: { "orchestra.project": "project/empty" },
      repos: [],
      prompt: "Try an empty sandbox",
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Sandboxes lists only unlabeled sessions and creates a plain session without project metadata", async () => {
  const originalFetch = globalThis.fetch;
  const requests: { url: string; method: string; authorization: string | null; body: string }[] = [];
  const auth: Auth = {
    mode: "entra",
    signedIn: true,
    sandApiUrl: "https://sand.example.test",
    sandWebUrl: "https://sand-web.example.test",
    sandSessionConfigured: true,
    token: async () => "orchestra-token",
    silentSandToken: async () => "person-delegated-token",
    sandToken: async () => "person-delegated-token",
    connectSand: async () => {},
    start: async () => {},
    signOut: () => {},
  };
  const wireSession = (id: string, labels: Record<string, string>) => ({
    id, projectId: "", title: id, ownerUserId: "alice", visibility: "private" as const,
    mode: "chat" as const, source: "bridge" as const, harness: "omp", status: "idle" as const,
    statusVersion: 1, attention: "none" as const, currentSandboxId: `sandbox-${id}`, repos: [],
    backend: "azure", capabilities: [], lastSeq: 0, lastReadSeq: 0,
    createdAt: "2026-11-29T10:00:00.000Z", updatedAt: "2026-11-29T10:00:00.000Z", archivedAt: null, labels,
  });
  globalThis.fetch = async (input, init) => {
    const request = input instanceof Request ? input : new Request(input, init);
    requests.push({ url: request.url, method: request.method, authorization: request.headers.get("authorization"), body: await request.clone().text() });
    if (request.method === "GET") return Response.json({ sessions: [
      wireSession("project-session", { "orchestra.project": "project/1" }),
      wireSession("plain-session", {}),
    ] });
    return Response.json({ session: { id: "plain-created" } }, { status: 201 });
  };
  try {
    const api = new OrchestraApi(auth, () => {});
    expect((await api.plainSessions()).map((session) => session.id)).toEqual(["plain-session"]);
    expect(requests[0]).toMatchObject({
      url: "https://sand.example.test/v1/sessions",
      method: "GET",
      authorization: "Bearer person-delegated-token",
    });

    expect(await api.createPlainSession("azure-west", "openai/gpt-5.1")).toBe("plain-created");
    const body = JSON.parse(requests[1]!.body);
    expect(body).toMatchObject({
      backend: "azure-west", harness: "omp", sandbox: { new: {} }, repos: [],
      model: "openai/gpt-5.1", approvalMode: "auto",
    });
    expect(body).not.toHaveProperty("project");
    expect(body).not.toHaveProperty("labels");
    expect(requests[1]?.authorization).toBe("Bearer person-delegated-token");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("project session lists filter with the orchestra.project label", async () => {
  const originalFetch = globalThis.fetch;
  let requestUrl = "";
  const auth: Auth = {
    mode: "entra",
    signedIn: true,
    sandApiUrl: "https://sand.example.test",
    sandWebUrl: null,
    sandSessionConfigured: true,
    token: async () => "orchestra-service-token",
    silentSandToken: async () => "person-delegated-token",
    sandToken: async () => "person-delegated-token",
    connectSand: async () => {},
    start: async () => {},
    signOut: () => {},
  };
  globalThis.fetch = async (input, init) => {
    const request = input instanceof Request ? input : new Request(input, init);
    requestUrl = request.url;
    return Response.json({ sessions: [] });
  };
  try {
    await new OrchestraApi(auth, () => {}).projectSessions("project/1");
    expect(new URL(requestUrl).searchParams.get("label")).toBe("orchestra.project=project/1");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Sand auth uses the primary silent token before fallback sign-in", async () => {
  const calls: string[] = [];
  const primary = {
    signedIn: true,
    token: async () => "orchestra-token",
    tokenFor: async (scope: string) => {
      calls.push(`silent:${scope}`);
      return "silent-sand-token";
    },
  } as unknown as EntraSignIn;
  const fallback = {
    token: async () => {
      calls.push("fallback");
      return "fallback-sand-token";
    },
  } as unknown as EntraSignIn;
  const auth = new EntraAuth(primary, fallback, {
    apiUrl: "https://sand.example.test",
    webUrl: null,
    userScope: "api://sand/sand.use",
  });

  expect(await auth.sandToken()).toBe("silent-sand-token");
  expect(calls).toEqual(["silent:api://sand/sand.use"]);
});

test("Sand auth uses the secondary token only when silent acquisition returns null", async () => {
  const calls: string[] = [];
  const primary = {
    signedIn: true,
    token: async () => "orchestra-token",
    tokenFor: async (scope: string) => {
      calls.push(`silent:${scope}`);
      return null;
    },
  } as unknown as EntraSignIn;
  const fallback = {
    token: async () => {
      calls.push("fallback");
      return "fallback-sand-token";
    },
  } as unknown as EntraSignIn;
  const auth = new EntraAuth(primary, fallback, {
    apiUrl: "https://sand.example.test",
    webUrl: null,
    userScope: "api://sand/sand.use",
  });

  expect(await auth.sandToken()).toBe("fallback-sand-token");
  expect(calls).toEqual(["silent:api://sand/sand.use", "fallback"]);
});

test("the labels capability is unavailable on an older service", async () => {
  const originalFetch = globalThis.fetch;
  let path = "";
  const auth: Auth = {
    mode: "dev", signedIn: true, sandApiUrl: null, sandWebUrl: null, sandSessionConfigured: false,
    token: async () => "dev:test", silentSandToken: async () => null, sandToken: async () => null,
    connectSand: async () => {}, start: async () => {}, signOut: () => {},
  };
  globalThis.fetch = async (input) => {
    path = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    return Response.json({ error: { code: "not_found", message: "no such route" } }, { status: 404 });
  };
  try {
    expect(await new OrchestraApi(auth, () => {}).workLabels("project")).toBeNull();
    expect(new URL(path, "http://localhost").pathname).toBe("/v1/projects/project/labels");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("a work item edit sends PATCH with the version, title, description and priority", async () => {
  const originalFetch = globalThis.fetch;
  const requests: { url: string; method: string; body: string | undefined }[] = [];
  const auth: Auth = {
    mode: "dev", signedIn: true, sandApiUrl: null, sandWebUrl: null, sandSessionConfigured: false,
    token: async () => "dev:test", silentSandToken: async () => null, sandToken: async () => null,
    connectSand: async () => {}, start: async () => {}, signOut: () => {},
  };
  globalThis.fetch = async (input, init) => {
    requests.push({ url: String(input), method: init?.method ?? "GET", body: typeof init?.body === "string" ? init.body : undefined });
    return Response.json({ id: "wi_1", version: 3 });
  };
  try {
    const api = new OrchestraApi(auth, () => {});
    await api.updateWorkItem("prj_1", "wi_1", { expectedVersion: 2, title: "Fix the parser", description: "Keep the cursor.", priority: 5 });
    expect(requests).toHaveLength(1);
    expect(requests[0]!.method).toBe("PATCH");
    expect(new URL(requests[0]!.url, "http://localhost").pathname).toBe("/v1/projects/prj_1/work/wi_1");
    expect(JSON.parse(requests[0]!.body!)).toEqual({ expectedVersion: 2, title: "Fix the parser", description: "Keep the cursor.", priority: 5 });
  } finally {
    globalThis.fetch = originalFetch;
  }
});
test("work item creation can start in Ready", async () => {
  const originalFetch = globalThis.fetch;
  let requestBody: unknown;
  const auth: Auth = {
    mode: "dev", signedIn: true, sandApiUrl: null, sandWebUrl: null, sandSessionConfigured: false,
    token: async () => "dev:test", silentSandToken: async () => null, sandToken: async () => null,
    connectSand: async () => {}, start: async () => {}, signOut: () => {},
  };
  globalThis.fetch = async (_input, init) => {
    requestBody = JSON.parse(String(init?.body));
    return Response.json({ id: "wi_1" });
  };
  try {
    await new OrchestraApi(auth, () => {}).createWorkItem("prj_1", "Start here", "ready");
    expect(requestBody).toMatchObject({ title: "Start here", state: "ready", dependencies: [] });
  } finally {
    globalThis.fetch = originalFetch;
  }
});
