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
  test("includes worker validation directive without TUI slash list", () => {
    const dir = mkdtempSync(join(tmpdir(), "orca-prompt-"));
    const prompt = resolveWorkerSystemPrompt(dir, "autonomous");
    expect(prompt).toContain("CLOUD WORKER SESSION");
    expect(prompt).toContain("WORKSPACE VALIDATION");
    expect(prompt).toContain("orca pipeline validate --context sandbox");
    expect(prompt).not.toContain("INTERACTIVE TUI");
    expect(prompt).not.toContain("/copy");
  });

  test("includes validation directive even without AGENTS.md", () => {
    const dir = mkdtempSync(join(tmpdir(), "orca-prompt-"));
    const prompt = resolveWorkerSystemPrompt(dir, "autonomous");
    expect(prompt).toContain("orca pipeline validate --context sandbox");
    expect(prompt).not.toContain("PROJECT CONTEXT (AGENTS.md)");
  });

  test("includes AGENTS.md when present as optional repo overlay", () => {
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
    expect(prompt).toContain("/validate");
    expect(prompt).toContain("WORKSPACE VALIDATION");
    expect(prompt).toContain("orca pipeline validate --context sandbox");
  });
});

describe("resolveSystemPrompt", () => {
  test("defaults to worker profile", () => {
    const dir = mkdtempSync(join(tmpdir(), "orca-prompt-"));
    const prompt = resolveSystemPrompt(dir, "interactive");
    expect(prompt).toContain("CLOUD WORKER SESSION");
  });
});
