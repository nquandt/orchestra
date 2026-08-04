import { afterEach, describe, expect, test } from "bun:test";
import {
  createServiceBusClient,
  isDevelopmentEmulator,
  serviceBusClientOptions,
  serviceBusNamespaceFqdn,
} from "./sb-transport.js";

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

describe("credential selection", () => {
  const saved = { ns: process.env.SERVICE_BUS_NAMESPACE, host: process.env.MESSAGING_HOST };

  afterEach(() => {
    if (saved.ns === undefined) delete process.env.SERVICE_BUS_NAMESPACE;
    else process.env.SERVICE_BUS_NAMESPACE = saved.ns;
    if (saved.host === undefined) delete process.env.MESSAGING_HOST;
    else process.env.MESSAGING_HOST = saved.host;
  });

  test("reads the namespace from either variable, preferring the explicit one", () => {
    process.env.MESSAGING_HOST = "from-host.servicebus.windows.net";
    expect(serviceBusNamespaceFqdn()).toBe("from-host.servicebus.windows.net");
    process.env.SERVICE_BUS_NAMESPACE = "explicit.servicebus.windows.net";
    expect(serviceBusNamespaceFqdn()).toBe("explicit.servicebus.windows.net");
  });

  test("prefers managed identity over an injected SAS string", async () => {
    // The point of the change: a sandbox should authenticate as itself rather than
    // be handed a namespace-wide key.
    process.env.SERVICE_BUS_NAMESPACE = "orchestra.servicebus.windows.net";
    const { auth } = await createServiceBusClient(AZURE);
    expect(auth).toBe("identity");
  });

  test("falls back to SAS against the emulator, which has no Entra identity", async () => {
    // Without this the local stack breaks: the emulator cannot authenticate a token.
    process.env.SERVICE_BUS_NAMESPACE = "orchestra.servicebus.windows.net";
    const { auth } = await createServiceBusClient(EMULATOR);
    expect(auth).toBe("sas");
  });

  test("uses SAS when no namespace is configured", async () => {
    delete process.env.SERVICE_BUS_NAMESPACE;
    delete process.env.MESSAGING_HOST;
    const { auth } = await createServiceBusClient(AZURE);
    expect(auth).toBe("sas");
  });

  test("fails loudly when neither credential is available", async () => {
    // Silence here is the expensive failure: the worker would run the whole turn and
    // emit every event to stdout, leaving the job at Running for ever.
    delete process.env.SERVICE_BUS_NAMESPACE;
    delete process.env.MESSAGING_HOST;
    await expect(createServiceBusClient("")).rejects.toThrow(/No Service Bus credentials/);
  });
});
