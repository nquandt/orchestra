import { describe, expect, test, mock } from "bun:test";
import { listJobs } from "./jobs.ts";

describe("listJobs", () => {
  test("fetches jobs and prints standard columns", async () => {
    const jobs = [
      {
        id: "abc123",
        status: "Completed",
        gitCommitSha: "sha1",
        prUrl: "https://example/pr/1",
        model: "gpt-5",
        createdAt: "2026-01-01",
      },
    ];

    const request = mock(async () => jobs);
    const print = mock(() => undefined);

    await listJobs({ apiUrl: "http://localhost:5013", token: "t" }, { request, print });

    expect(request).toHaveBeenCalledWith("http://localhost:5013", "/api/jobs", { token: "t" });
    expect(print).toHaveBeenCalledWith(jobs, {
      columns: ["id", "status", "gitCommitSha", "prUrl", "model", "createdAt"],
      headers: { createdAt: "CREATED", gitCommitSha: "COMMIT", prUrl: "PR" },
    });
  });
});
