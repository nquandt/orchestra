import { describe, expect, test } from "bun:test";
import { createOrcaCommandRegistry } from "./orca-commands.ts";
import type { Config } from "../types.ts";

const testCfg = { apiUrl: "http://x", token: "t" } as Config;

describe("orcaCommands", () => {
  test("returns invalid args when subcommand missing", async () => {
    const registry = createOrcaCommandRegistry();
    const result = await registry.dispatch("/job", { cfg: testCfg });
    expect(result).toEqual({
      kind: "error",
      code: "INVALID_ARGS",
      message: "Missing subcommand for /job",
    });
  });

  test("returns unknown for unregistered subcommand", async () => {
    const registry = createOrcaCommandRegistry();
    const result = await registry.dispatch("/job nope", { cfg: testCfg });
    expect(result).toEqual({
      kind: "error",
      code: "UNKNOWN_COMMAND",
      message: "Unknown command: /job nope",
    });
  });
});
