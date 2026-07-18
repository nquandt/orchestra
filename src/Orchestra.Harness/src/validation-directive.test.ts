import { describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { hasPipelineContract, validationDirective } from "./validation-directive.js";

describe("hasPipelineContract", () => {
  test("returns false when .orchestra/pipeline.yaml is missing", async () => {
    const dir = await mkdtemp(join(tmpdir(), "orca-harness-"));
    try {
      expect(hasPipelineContract(dir)).toBe(false);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("returns true when pipeline.yaml exists", async () => {
    const dir = await mkdtemp(join(tmpdir(), "orca-harness-"));
    try {
      const orchestraDir = join(dir, ".orchestra");
      await mkdir(orchestraDir, { recursive: true });
      await writeFile(join(orchestraDir, "pipeline.yaml"), "version: 1\nworkflows: {}\n");
      expect(hasPipelineContract(dir)).toBe(true);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe("validationDirective", () => {
  test("worker profile describes Orchestra-managed validation without agent orca commands", () => {
    const text = validationDirective("worker");
    expect(text).toContain("Orchestra-managed");
    expect(text).toContain("do NOT run orca pipeline validate yourself");
    expect(text).toContain("At job start");
    expect(text).toContain("before git push");
    expect(text).not.toContain("Run: `orca pipeline validate");
  });

  test("uses ORCA_CLI_SELF when set by repo launcher", () => {
    process.env.ORCA_CLI_SELF = "./orca";
    const text = validationDirective("local-tui");
    expect(text).toContain("CONSTRAINT: Do NOT run");
    expect(text).toContain("/validate");
    expect(text).not.toContain("Run: `orca pipeline validate");
    delete process.env.ORCA_CLI_SELF;
  });

  test("local-tui profile mentions /validate for users", () => {
    const text = validationDirective("local-tui");
    expect(text).toContain("/validate");
    expect(text).toContain("CONSTRAINT: Do NOT run");
    expect(text).not.toContain("Run: `orca pipeline validate");
  });

  test("worker profile for discovered toolchain does not tell agent to run validate", async () => {
    const dir = await mkdtemp(join(tmpdir(), "orca-harness-"));
    try {
      await writeFile(join(dir, "package.json"), JSON.stringify({ name: "demo", scripts: { build: "echo ok" } }));
      await writeFile(join(dir, "package-lock.json"), "{}");
      const text = validationDirective("worker", dir);
      expect(text).toContain("discovered toolchain");
      expect(text).toContain("Orchestra-managed");
      expect(text).not.toContain("Run: `orca pipeline validate");
      expect(text).toContain("package.json");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("local-tui discovery profile tells agent NOT to run validation itself", async () => {
    const dir = await mkdtemp(join(tmpdir(), "orca-harness-"));
    try {
      await writeFile(join(dir, "package.json"), JSON.stringify({ name: "demo", scripts: { build: "echo ok" } }));
      await writeFile(join(dir, "package-lock.json"), "{}");
      const text = validationDirective("local-tui", dir);
      expect(text).toContain("CONSTRAINT: Do NOT run");
      expect(text).toContain("/validate");
      expect(text).toContain("discovered toolchain");
      expect(text).not.toContain("Run: `orca pipeline validate");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("returns empty string when repo has no pipeline contract and no discovery markers", async () => {
    const dir = await mkdtemp(join(tmpdir(), "orca-harness-"));
    try {
      expect(validationDirective("worker", dir)).toBe("");
      expect(validationDirective("local-tui", dir)).toBe("");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
