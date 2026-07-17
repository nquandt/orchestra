import { describe, expect, test } from "bun:test";
import { resolveSandboxToolsDir } from "./provision.ts";

describe("resolveSandboxToolsDir", () => {
  test("defaults to /sandbox/.orchestra/tools", () => {
    expect(resolveSandboxToolsDir({})).toBe("/sandbox/.orchestra/tools");
  });

  test("uses ORCHESTRA_SCRATCH_DIR when set", () => {
    expect(resolveSandboxToolsDir({ ORCHESTRA_SCRATCH_DIR: "/tmp/scratch" })).toBe("/tmp/scratch/tools");
  });
});
