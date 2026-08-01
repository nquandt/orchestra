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
