import { describe, expect, test } from "bun:test";
import { nextCheckDelayMs, shouldRenew, startTokenRenewal } from "./token-renewal.js";

const MINUTE = 60 * 1000;

describe("token-renewal: scheduling", () => {
  test("renews when inside the 10-minute window before expiry", () => {
    const now = new Date("2026-07-30T12:00:00Z");
    expect(shouldRenew(new Date("2026-07-30T12:05:00Z"), now)).toBe(true);
    expect(shouldRenew(new Date("2026-07-30T12:10:00Z"), now)).toBe(true);
  });

  test("does not renew while there is plenty of lifetime left", () => {
    const now = new Date("2026-07-30T12:00:00Z");
    expect(shouldRenew(new Date("2026-07-30T12:45:00Z"), now)).toBe(false);
  });

  test("an already-expired token still reports as needing renewal", () => {
    const now = new Date("2026-07-30T12:00:00Z");
    expect(shouldRenew(new Date("2026-07-30T11:00:00Z"), now)).toBe(true);
  });

  test("a fresh 1h token is next checked ~50 minutes out", () => {
    const now = new Date("2026-07-30T12:00:00Z");
    const delay = nextCheckDelayMs(new Date("2026-07-30T13:00:00Z"), now);
    expect(delay).toBe(50 * MINUTE);
  });

  test("the delay never drops below the one-minute floor", () => {
    // Without a floor, a near-expired or past-expiry token would spin the loop.
    const now = new Date("2026-07-30T12:00:00Z");
    expect(nextCheckDelayMs(new Date("2026-07-30T12:05:00Z"), now)).toBe(MINUTE);
    expect(nextCheckDelayMs(new Date("2026-07-30T11:00:00Z"), now)).toBe(MINUTE);
  });
});

describe("token-renewal: startup", () => {
  const saved = { ...process.env };
  const restore = () => {
    process.env = { ...saved };
  };

  test("is a no-op when the sandbox has no job token", () => {
    delete process.env.ORCA_TOKEN;
    process.env.ORCA_API_URL = "http://localhost:5000";
    process.env.ORCA_JOB_ID = "job_a";

    const logs: string[] = [];
    const stop = startTokenRenewal({ log: (m) => logs.push(m), logError: (m) => logs.push(m) });

    // Local and test runs legitimately have no API credential — that must not be an error.
    expect(logs).toEqual([]);
    stop();
    restore();
  });

  test("is a no-op when there is no API url", () => {
    process.env.ORCA_TOKEN = "tok";
    delete process.env.ORCA_API_URL;

    const logs: string[] = [];
    const stop = startTokenRenewal({ log: (m) => logs.push(m), logError: (m) => logs.push(m) });

    expect(logs).toEqual([]);
    stop();
    restore();
  });

  test("warns and assumes a 1h TTL when the expiry stamp is unparseable", () => {
    process.env.ORCA_TOKEN = "tok";
    process.env.ORCA_API_URL = "http://localhost:5000";
    process.env.ORCA_JOB_ID = "job_a";
    process.env.ORCA_TOKEN_EXPIRES_AT = "not-a-date";

    const errors: string[] = [];
    const stop = startTokenRenewal({ log: () => {}, logError: (m) => errors.push(m) });

    expect(errors.length).toBe(1);
    expect(errors[0]).toContain("unparseable");
    stop();
    restore();
  });
});
