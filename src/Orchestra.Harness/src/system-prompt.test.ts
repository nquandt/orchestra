import { describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  resolveLocalTuiSystemPrompt,
  resolveSystemPrompt,
  resolveWorkerSystemPrompt,
} from "./system-prompt.js";

describe("resolveWorkerSystemPrompt", () => {
  test("does not include TUI slash-command directives", () => {
    const dir = mkdtempSync(join(tmpdir(), "orca-prompt-"));
    const prompt = resolveWorkerSystemPrompt(dir, "autonomous");
    expect(prompt).toContain("CLOUD WORKER SESSION");
    expect(prompt).not.toContain("INTERACTIVE TUI");
    expect(prompt).not.toContain("/copy");
  });

  test("includes AGENTS.md when present", () => {
    const dir = mkdtempSync(join(tmpdir(), "orca-prompt-"));
    writeFileSync(join(dir, "AGENTS.md"), "# Worker project\nUse dotnet.");
    const prompt = resolveWorkerSystemPrompt(dir, "interactive");
    expect(prompt).toContain("Worker project");
  });
});

describe("resolveLocalTuiSystemPrompt", () => {
  test("includes TUI directives and AGENTS.md", () => {
    const dir = mkdtempSync(join(tmpdir(), "orca-prompt-"));
    writeFileSync(join(dir, "AGENTS.md"), "# Test project\nUse bun.");
    const prompt = resolveLocalTuiSystemPrompt(dir, "interactive");
    expect(prompt).toContain("Test project");
    expect(prompt).toContain("INTERACTIVE TUI");
    expect(prompt).toContain("/continue");
  });
});

describe("resolveSystemPrompt", () => {
  test("defaults to worker profile", () => {
    const dir = mkdtempSync(join(tmpdir(), "orca-prompt-"));
    const prompt = resolveSystemPrompt(dir, "interactive");
    expect(prompt).toContain("CLOUD WORKER SESSION");
  });
});
