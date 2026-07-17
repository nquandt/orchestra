import { afterEach, describe, expect, test } from "bun:test";
import { resolveMaxToolSteps } from "./config.js";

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
