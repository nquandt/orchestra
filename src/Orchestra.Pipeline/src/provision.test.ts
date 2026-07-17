import { describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { provisionPipeline, resolveSandboxToolsDir } from "./provision.ts";

describe("resolveSandboxToolsDir", () => {
  test("defaults to /sandbox/.orchestra/tools", () => {
    expect(resolveSandboxToolsDir({})).toBe("/sandbox/.orchestra/tools");
  });

  test("uses ORCHESTRA_SCRATCH_DIR when set", () => {
    expect(resolveSandboxToolsDir({ ORCHESTRA_SCRATCH_DIR: "/tmp/scratch" })).toBe("/tmp/scratch/tools");
  });
});

describe("provisionPipeline", () => {
  test("skips when no contract or discovery markers", async () => {
    const repoDir = mkdtempSync(join(tmpdir(), "orca-provision-"));
    const result = await provisionPipeline({ repoDir, toolsDir: join(repoDir, "tools") });
    expect(result.success).toBe(true);
    expect(result.skipped).toBe(true);
    expect(result.message).toContain("nothing to provision");
  });

  test("skips when contract cannot be loaded", async () => {
    const repoDir = mkdtempSync(join(tmpdir(), "orca-provision-"));
    mkdirSync(join(repoDir, ".orchestra"), { recursive: true });
    writeFileSync(join(repoDir, ".orchestra", "pipeline.yaml"), "not: valid: yaml: [");
    const result = await provisionPipeline({ repoDir, toolsDir: join(repoDir, "tools") });
    expect(result.success).toBe(true);
    expect(result.skipped).toBe(true);
    expect(result.message).toContain("could not be loaded");
  });
});
