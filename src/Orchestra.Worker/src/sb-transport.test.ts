import { describe, expect, test } from "bun:test";
import { isDevelopmentEmulator, serviceBusClientOptions } from "./sb-transport.js";

const EMULATOR =
  "Endpoint=sb://servicebus-emulator;SharedAccessKeyName=RootManageSharedAccessKey;SharedAccessKey=k;UseDevelopmentEmulator=true;";
const AZURE =
  "Endpoint=sb://orchestra.servicebus.windows.net/;SharedAccessKeyName=Send;SharedAccessKey=k;";

describe("isDevelopmentEmulator", () => {
  test("recognises the emulator connection string compose supplies", () => {
    expect(isDevelopmentEmulator(EMULATOR)).toBe(true);
  });

  test("does not match a real Azure namespace", () => {
    expect(isDevelopmentEmulator(AZURE)).toBe(false);
  });

  test("does not match a namespace merely named like the flag", () => {
    // Guards the obvious sloppy implementation, `conn.includes("UseDevelopmentEmulator")`.
    expect(
      isDevelopmentEmulator("Endpoint=sb://UseDevelopmentEmulator.servicebus.windows.net/;"),
    ).toBe(false);
  });

  test("does not match when explicitly disabled", () => {
    expect(isDevelopmentEmulator(`${AZURE}UseDevelopmentEmulator=false;`)).toBe(false);
  });
});

describe("serviceBusClientOptions", () => {
  test("uses plain AMQP against the emulator, which cannot do WebSockets", async () => {
    // The regression this pins: forcing WebSockets here made every local worker
    // exit 1 before its first turn, so no agent turn had ever run locally.
    const opts = await serviceBusClientOptions(EMULATOR);
    expect(opts).not.toHaveProperty("webSocketOptions");
  });

  test("keeps WebSocket transport against real Azure", async () => {
    // Load-bearing in Azure: a sandbox's egress is restricted to HTTPS, so raw
    // AMQP on 5671 is not reachable from one.
    const opts = await serviceBusClientOptions(AZURE);
    expect(opts).toHaveProperty("webSocketOptions");
  });
});
