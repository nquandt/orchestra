import { describe, expect, test } from "bun:test";
import { shouldSkipRelativePath } from "./path-filters.js";

describe("shouldSkipRelativePath", () => {
  test("skips build artifact paths", () => {
    expect(shouldSkipRelativePath("src/Foo/bin/Debug/app.dll")).toBe(true);
    expect(shouldSkipRelativePath("node_modules/zod/index.js")).toBe(true);
    expect(shouldSkipRelativePath(".git/config")).toBe(true);
  });

  test("allows normal source paths", () => {
    expect(shouldSkipRelativePath("src/Orchestra.Cli/src/index.ts")).toBe(false);
    expect(shouldSkipRelativePath("README.md")).toBe(false);
  });
});
