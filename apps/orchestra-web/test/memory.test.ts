import { expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { OrchestraApi, type Auth } from "../src/api.ts";
import { MemoryEntries } from "../src/memory.tsx";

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

test("the project memory call pages with before", async () => {
  const originalFetch = globalThis.fetch;
  const urls: string[] = [];
  globalThis.fetch = async (input) => {
    urls.push(typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url);
    return Response.json({ items: [], next: null });
  };
  try {
    const api = new OrchestraApi(auth, () => {});
    expect(await api.projectMemory("prj_1")).toEqual({ items: [], next: null });
    await api.projectMemory("prj_1", "mem_a/b");
    expect(urls.map((url) => new URL(url, "http://localhost").pathname + new URL(url, "http://localhost").search)).toEqual([
      "/v1/projects/prj_1/memory",
      "/v1/projects/prj_1/memory?before=mem_a%2Fb",
    ]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("the memory entries show the text, the author and the session, or an empty state", () => {
  const html = renderToStaticMarkup(createElement(MemoryEntries, {
    entries: [{ id: "mem_1", projectId: "prj_1", author: "alice", sessionId: "ses_1", text: "The build uses bun.", createdAt: "2026-12-01T10:00:00.000Z" }],
  }));
  expect(html).toContain("The build uses bun.");
  expect(html).toContain("alice");
  expect(html).toContain("ses_1");
  expect(renderToStaticMarkup(createElement(MemoryEntries, { entries: [] }))).toContain("No memory yet.");
});
