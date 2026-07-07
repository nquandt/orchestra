import { describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { resolveRgPath, resetRgPathCache } from "./resolve-rg.js";
import { searchFilesFallback } from "./grep-fallback.js";
import { grepTool } from "./grep.js";

const agentRoot = join(import.meta.dir, "../..");

describe("resolveRgPath", () => {
  test("returns bundled @vscode/ripgrep or PATH rg", () => {
    resetRgPathCache();
    const path = resolveRgPath();
    expect(path === null || path.endsWith("/rg") || path.endsWith("\\rg.exe")).toBe(true);
  });
});

describe("grepTool", () => {
  test("finds pattern in repo via ripgrep or JS fallback", async () => {
    const result = await grepTool.execute(
      { pattern: "resolveRgPath", path: "src/tools" },
      { cwd: agentRoot, toolCallId: "t1", signal: AbortSignal.timeout(30_000) },
    );
    expect(result.isError).toBe(false);
    expect(result.content).toContain("resolve-rg");
  });

  test("returns no matches for absent pattern", async () => {
    const dir = mkdtempSync(join(tmpdir(), "orca-grep-empty-"));
    writeFileSync(join(dir, "sample.txt"), "hello world\n");
    const result = await grepTool.execute(
      { pattern: "xyzzy_absolutely_no_match_87456321", path: dir },
      { cwd: agentRoot, toolCallId: "t2", signal: AbortSignal.timeout(30_000) },
    );
    expect(result.isError).toBe(false);
    expect(result.content).toBe("(no matches)");
  });
});

describe("searchFilesFallback", () => {
  test("finds matches without ripgrep", () => {
    const root = import.meta.dir;
    const out = searchFilesFallback("resolveRgPath", root, false);
    expect(out).toContain("resolve-rg");
  });
});
