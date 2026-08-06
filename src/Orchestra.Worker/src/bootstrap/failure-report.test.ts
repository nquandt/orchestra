import { beforeEach, describe, expect, test } from "bun:test";
import { bootErr, initBootstrapLog } from "./log.js";
import { describeBootstrapFailure } from "./failure-report.js";

describe("describeBootstrapFailure", () => {
  beforeEach(() => {
    initBootstrapLog();
  });

  test("carries the reason, not just the step that failed", () => {
    // The exact shape that cost an investigation: the summary names the step, and only
    // the lines beneath it say which branch git could not find.
    bootErr("git clone failed for https://dev.azure.com/org/proj/_git/repo (branch main) after 3 attempts");
    bootErr("  fatal: Remote branch main not found in upstream origin");

    const report = describeBootstrapFailure("repository preparation failed — cannot run agent without git");

    expect(report).toContain("repository preparation failed");
    expect(report).toContain("Remote branch main not found in upstream origin");
  });

  test("a PAT in git's own stderr never reaches the job row", () => {
    // git echoes the remote it failed against, and that remote carries the PAT. This
    // detail used to die with the sandbox; now that it outlives the job it must be
    // redacted, or the diagnostic becomes a credential leak.
    bootErr("fatal: Authentication failed for 'https://pat:supersecrettoken@dev.azure.com/org/proj/_git/repo'");

    const report = describeBootstrapFailure("repository preparation failed");

    expect(report).not.toContain("supersecrettoken");
    expect(report).toContain("[REDACTED]");
  });

  test("the summary is not repeated when it was also logged via bootErr", () => {
    // index.ts calls bootErr(msg) before reporting, so the summary is already in the
    // buffer — echoing it back would double every failure message.
    const summary = "repository preparation failed";
    bootErr(summary);

    expect(describeBootstrapFailure(summary)).toBe(summary);
  });

  test("a failure with no logged detail reports just the summary", () => {
    expect(describeBootstrapFailure("something broke")).toBe("something broke");
  });

  test("a runaway detail is truncated rather than sent whole", () => {
    for (let i = 0; i < 20; i++) bootErr("x".repeat(200));

    const report = describeBootstrapFailure("failed");

    expect(report.length).toBeLessThanOrEqual(1501);
    expect(report.endsWith("…")).toBe(true);
  });

  test("errors from a previous run do not leak into this one", () => {
    bootErr("stale error from an earlier bootstrap");
    initBootstrapLog();

    expect(describeBootstrapFailure("fresh failure")).toBe("fresh failure");
  });
});
