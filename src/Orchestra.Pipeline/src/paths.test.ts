import { describe, expect, test } from "bun:test";
import { pathMatches, resolveWorkflowForPaths } from "./paths.ts";

describe("pathMatches", () => {
  test("matches glob patterns", () => {
    expect(pathMatches("**/*", "src/foo.ts")).toBe(true);
    expect(pathMatches("docs/**", "docs/readme.md")).toBe(true);
    expect(pathMatches("docs/**", "src/docs/readme.md")).toBe(false);
    expect(pathMatches("*.md", "README.md")).toBe(true);
    expect(pathMatches("*.md", "docs/README.md")).toBe(false);
  });
});

describe("resolveWorkflowForPaths", () => {
  test("skips when only excluded paths changed", () => {
    const result = resolveWorkflowForPaths(
      "validate",
      {
        include: ["**/*"],
        exclude: ["spec/**", "*.md"],
      },
      ["spec/spikes/s07.md", "README.md"],
    );
    expect(result.skipped).toBe(true);
  });

  test("selects variant workflow", () => {
    const result = resolveWorkflowForPaths(
      "validate",
      {
        include: ["**/*"],
        variants: [{ paths: ["src/Orchestra.Web/**"], use: "validate-frontend" }],
      },
      ["src/Orchestra.Web/src/App.tsx"],
    );
    expect(result).toEqual({ workflow: "validate-frontend", skipped: false });
  });
});
