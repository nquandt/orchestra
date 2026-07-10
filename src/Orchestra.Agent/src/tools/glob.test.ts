import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { globTool } from "./glob.js";

const agentRoot = join(import.meta.dir, "../..");

describe("globTool", () => {
  test("returns paths relative to session cwd when search path is scoped", async () => {
    const result = await globTool.execute(
      { pattern: "glob.ts", path: "src/tools" },
      { cwd: agentRoot, toolCallId: "t1", signal: AbortSignal.timeout(30_000) },
    );
    expect(result.isError).toBe(false);
    expect(result.content).toBe("src/tools/glob.ts");
  });

  test("returns paths relative to session cwd when searching from cwd", async () => {
    const result = await globTool.execute(
      { pattern: "src/tools/glob.ts" },
      { cwd: agentRoot, toolCallId: "t2", signal: AbortSignal.timeout(30_000) },
    );
    expect(result.isError).toBe(false);
    expect(result.content).toBe("src/tools/glob.ts");
  });
});
