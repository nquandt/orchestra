import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "bun:test";
import { loadConfig, resolveMaxToolSteps } from "./config.js";

const saved: Record<string, string | undefined> = {};

function setEnv(key: string, value: string | undefined) {
  if (!(key in saved)) saved[key] = process.env[key];
  if (value === undefined) delete process.env[key];
  else process.env[key] = value;
}

afterEach(() => {
  for (const [key, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

describe("resolveMaxToolSteps", () => {
  test("defaults to 80", () => {
    setEnv("JOB_MAX_TOOL_STEPS", undefined);
    setEnv("JOB_CREATED_BY", undefined);
    expect(resolveMaxToolSteps()).toBe(80);
  });

  test("continuation jobs get 160", () => {
    setEnv("JOB_MAX_TOOL_STEPS", undefined);
    setEnv("JOB_CREATED_BY", "continued-from:e3c241922e85");
    expect(resolveMaxToolSteps()).toBe(160);
  });

  test("explicit override wins", () => {
    setEnv("JOB_CREATED_BY", "continued-from:abc");
    setEnv("JOB_MAX_TOOL_STEPS", "200");
    expect(resolveMaxToolSteps()).toBe(200);
  });
});

describe("autoPush", () => {
  function configWith(value: string | undefined) {
    setEnv("ORCHESTRA_AUTO_PUSH", value);
    setEnv("JOB_ID", "job-autopush");
    setEnv("JOB_PROMPT", "hello");
    // `loadConfig` creates the scratch directory, which defaults under /sandbox —
    // writable in a sandbox running as root, and EACCES on a CI runner that is
    // not. These three tests failed on Linux for that reason alone, and nobody
    // saw it because this workflow had never run on a pull request before.
    setEnv("ORCHESTRA_SCRATCH_DIR", mkdtempSync(join(tmpdir(), "orca-config-")));
    return loadConfig();
  }

  test("defaults to off when unset", () => {
    // The safety property: a session must not publish a branch to a real remote unless the
    // deployment opted in. Anyone experimenting used to push on their first turn.
    expect(configWith(undefined).autoPush).toBe(false);
  });

  test("stays off for anything that is not an affirmative value", () => {
    expect(configWith("false").autoPush).toBe(false);
    expect(configWith("").autoPush).toBe(false);
    expect(configWith("off").autoPush).toBe(false);
    expect(configWith("0").autoPush).toBe(false);
  });

  test("accepts the usual affirmative spellings", () => {
    expect(configWith("true").autoPush).toBe(true);
    expect(configWith("TRUE").autoPush).toBe(true);
    expect(configWith("1").autoPush).toBe(true);
    expect(configWith(" yes ").autoPush).toBe(true);
  });
});
