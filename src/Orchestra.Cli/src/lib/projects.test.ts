import { describe, expect, test, mock } from "bun:test";
import { resolveProjectRef } from "./projects.ts";

describe("resolveProjectRef", () => {
  test("matches id or unique name", async () => {
    const projects = [
      { id: "abc123", name: "Alpha" },
      { id: "def456", name: "Beta" },
    ];
    const doRequest = mock(async () => projects);

    expect((await resolveProjectRef("http://x", "t", "abc123", { request: doRequest })).id).toBe("abc123");
    expect((await resolveProjectRef("http://x", "t", "beta", { request: doRequest })).name).toBe("Beta");
    expect(doRequest).toHaveBeenCalledWith("http://x", "/api/projects", { token: "t" });
  });
});
