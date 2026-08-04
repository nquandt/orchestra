import { describe, expect, test } from "bun:test";
import { commandExists, isCapabilityAvailable, missingCapabilities } from "./capabilities.ts";

/**
 * The bun-node-fallback trap.
 *
 * `Bun.which("node")` resolves to `/usr/local/bun-node-fallback-bin/node` inside
 * any `oven/bun` image — bun impersonating node on a path no shell can see. Two
 * separate checks believed it, so provisioning skipped installing node, dropped
 * npm along with it ("npm ships with node"), reported success, and left the agent
 * to discover in its own time that neither existed. There was no provisioning log
 * to explain it, because nothing was provisioned.
 */
describe("commandExists", () => {
  test("does not count bun's node shim as a real node", () => {
    // The shim only exists in a bun image; skip where it is genuinely absent so
    // this asserts on the real thing rather than on a mock of it.
    const resolved = Bun.which("node");
    if (!resolved?.includes("bun-node-fallback-bin")) return;
    expect(commandExists("node")).toBe(false);
  });

  test("still finds bun itself", () => {
    expect(commandExists("bun")).toBe(true);
  });

  test("reports a command that exists nowhere as absent", () => {
    expect(commandExists("orchestra-definitely-not-a-real-binary")).toBe(false);
  });

  test("honours an explicit PATH so toolsDir installs count", () => {
    // A directory with nothing in it must not satisfy anything.
    expect(commandExists("bun", "/nonexistent-path-for-test")).toBe(false);
  });
});

describe("capability availability", () => {
  test("a capability whose command is the bun shim is not available", () => {
    const resolved = Bun.which("node");
    if (!resolved?.includes("bun-node-fallback-bin")) return;
    expect(isCapabilityAvailable("node", new Set(["node"]))).toBe(false);
    // …and therefore it is reported as missing, which is what triggers the install.
    expect(missingCapabilities(["node"], new Set(["node"]))).toContain("node");
  });

  test("a capability that was never provided is missing regardless of PATH", () => {
    expect(missingCapabilities(["dotnet"], new Set())).toContain("dotnet");
  });
});
