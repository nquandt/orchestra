/**
 * How a worker sandbox should reach Service Bus.
 *
 * A sandbox is an isolated container whose egress is usually restricted to HTTPS,
 * so against the real Azure Service Bus the worker tunnels AMQP over WebSockets
 * on 443 rather than using raw AMQP on 5671. That is why `webSocketOptions` is
 * passed at all, and it must keep being passed in Azure.
 *
 * **The local Service Bus emulator does not speak WebSockets.** It serves plain
 * AMQP on 5672 and nothing else, so a forced WebSocket transport produces
 *
 *     WebSocket connection to 'wss://servicebus-emulator/$servicebus/websocket' failed
 *
 * and the worker dies before its first turn.
 *
 * This mattered more than it looks. Because the transport was forced
 * unconditionally, **no agent turn had ever run on the local stack** — every
 * worker exited 1 within a second of starting. The lifecycle regression did not
 * catch it because its agent-turn assertion is skipped for a different reason
 * ("FOUNDRY_* not configured"), so the two gaps hid each other: configuring a
 * model does not help if the worker cannot connect, and the skip made it look
 * like the model was the only thing missing.
 *
 * The emulator advertises itself in the connection string, so the choice is made
 * from configuration rather than from a separate "am I local" flag that could
 * drift out of step with the connection string it is meant to describe.
 */
export function isDevelopmentEmulator(connectionString: string): boolean {
  return /(^|;)\s*UseDevelopmentEmulator\s*=\s*true\s*(;|$)/i.test(connectionString);
}

/**
 * Prefer the sandbox's own managed identity over an injected SAS connection string.
 *
 * An ACA sandbox inherits the user-assigned identity attached to its sandbox *group*, and exposes
 * it through the Container Apps MSI contract — `IDENTITY_ENDPOINT` + `IDENTITY_HEADER`, **not**
 * IMDS (169.254.169.254 is unreachable inside a sandbox). `DefaultAzureCredential` understands that
 * contract, so nothing here has to speak it directly.
 *
 * This exists so the platform stops handing every sandbox a namespace-wide SAS key. The identity
 * needs `Azure Service Bus Data Sender` + `Data Receiver` on the namespace; without them token
 * acquisition still succeeds and the *operation* is refused, so a failure here reads as an
 * authorization error rather than a credential one.
 */
export function serviceBusNamespaceFqdn(): string {
  return (process.env.SERVICE_BUS_NAMESPACE ?? process.env.MESSAGING_HOST ?? "").trim();
}

/**
 * Client options for a Service Bus connection: WebSocket transport against real
 * Azure, default AMQP against the emulator.
 */
export async function serviceBusClientOptions(connectionString: string) {
  const retryOptions = { maxRetries: 2, retryDelayInMs: 2000, timeoutInMs: 15000 };
  if (isDevelopmentEmulator(connectionString)) return { retryOptions };
  const WebSocket = (await import("ws")).default;
  return {
    webSocketOptions: { webSocket: WebSocket as unknown as typeof globalThis.WebSocket },
    retryOptions,
  };
}

/**
 * Build a Service Bus client, preferring managed identity and falling back to SAS.
 *
 * The fallback is deliberate and still load-bearing: the local stack runs the Service Bus emulator,
 * which has no notion of Entra identity, so `UseDevelopmentEmulator=true` must keep working. The
 * WebSocket-vs-AMQP choice above applies to both paths for the same egress reason.
 */
export async function createServiceBusClient(
  connectionString: string,
): Promise<{ client: import("@azure/service-bus").ServiceBusClient; auth: "identity" | "sas" }> {
  const { ServiceBusClient } = await import("@azure/service-bus");
  const fqdn = serviceBusNamespaceFqdn();
  const hasSas = connectionString.includes("Endpoint=");

  if (fqdn && !isDevelopmentEmulator(connectionString)) {
    const { DefaultAzureCredential } = await import("@azure/identity");
    // AZURE_CLIENT_ID pins which user-assigned identity to use when several are attached.
    const credential = new DefaultAzureCredential(
      process.env.AZURE_CLIENT_ID ? { managedIdentityClientId: process.env.AZURE_CLIENT_ID } : {},
    );
    const options = await serviceBusClientOptions("");
    return { client: new ServiceBusClient(fqdn, credential, options), auth: "identity" };
  }

  if (!hasSas) throw new Error("No Service Bus credentials: set SERVICE_BUS_NAMESPACE or SERVICE_BUS_CONNECTION");

  return {
    client: new ServiceBusClient(connectionString, await serviceBusClientOptions(connectionString)),
    auth: "sas",
  };
}
