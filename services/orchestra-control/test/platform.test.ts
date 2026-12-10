// Orchestra on the platform dashboard (src/platform.ts): optional, never throws, checks only local state.
import { expect, test } from "bun:test";
import { platformChecks, startPlatformStatus } from "../src/platform.ts";

const quiet = () => {};

test("off without settings: the service does not need the dashboard", async () => {
  const status = startPlatformStatus({ ping: async () => true }, { env: {}, log: quiet });
  await status.ready;
  expect(status.state).toBe("off");
  await status.close();
});

test("off, not thrown, when iroh cannot load", async () => {
  const status = startPlatformStatus(
    { ping: async () => true },
    { env: { PLATFORM_STATUS_KEY: "1".repeat(64), PLATFORM_DASHBOARD_IDS: "2".repeat(64) }, log: quiet, loadIroh: () => Promise.reject(new Error("no module")) },
  );
  await status.ready;
  expect(status.state).toBe("off");
  expect(status.reason).toContain("no module");
});

test("the checks: the store and the replica, from local state only", async () => {
  expect(await platformChecks({ ping: async () => true })).toEqual([{ name: "store", state: "ok" }]);
  expect(await platformChecks({ ping: async () => Promise.reject(new Error("x")) })).toEqual([
    { name: "store", state: "fail", detail: "the database does not answer" },
  ]);
  expect(await platformChecks({ ping: async () => true, handoff: () => ({ ready: true, role: "writer" }) })).toContainEqual({
    name: "replica",
    state: "ok",
    detail: "this instance is the writer",
  });
  expect(await platformChecks({ ping: async () => false, handoff: () => ({ ready: false, role: "starting" }) })).toEqual([
    { name: "store", state: "fail", detail: "the database does not answer" },
    { name: "replica", state: "warn", detail: "not ready (starting)" },
  ]);
});
