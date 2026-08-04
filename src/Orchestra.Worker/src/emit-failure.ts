/**
 * Report entrypoint / pre-worker failures to Service Bus so the Processor can
 * mark the job Failed and delete the sandbox.
 *
 * Usable two ways:
 *   - In-process: `await reportStartupFailure(error, phase)` from bootstrap.
 *   - As a script: `bun run src/emit-failure.ts "message"` (legacy fallback).
 */

import { createServiceBusClient, serviceBusNamespaceFqdn } from "./sb-transport.js";

/** Open a short-lived Service Bus connection and emit a single worker.error. */
export async function reportStartupFailure(
  error: string,
  phase = process.env.ORCHESTRA_FAILURE_PHASE || "entrypoint",
): Promise<void> {
  const jobId = process.env.JOB_ID;
  const sbConn = process.env.SERVICE_BUS_CONNECTION ?? "";
  if (!jobId || (!sbConn && !serviceBusNamespaceFqdn())) {
    console.error("[emit-failure] missing JOB_ID, or neither SERVICE_BUS_NAMESPACE nor SERVICE_BUS_CONNECTION — skipping SB report");
    return;
  }

  const { client } = await createServiceBusClient(sbConn);
  const sender = client.createSender("job-events");
  const data = { type: "worker.error", jobId, error, phase };
  await sender.sendMessages({
    body: JSON.stringify({ jobId, eventType: "worker.error", data: JSON.stringify(data) }),
    applicationProperties: { jobId, eventType: "worker.error" },
  });
  await sender.close();
  await client.close();
  console.log(`[emit-failure] reported startup failure for job ${jobId}`);
}

/** CLI entry: invoked as `bun run src/emit-failure.ts "message"`. */
async function main(): Promise<void> {
  const error = process.argv.slice(2).join(" ").trim() || "Worker startup failed";
  const watchdog = setTimeout(() => {
    console.error("[emit-failure] timed out reporting to Service Bus");
    process.exit(0);
  }, 20000);
  watchdog.unref();
  try {
    await reportStartupFailure(error);
  } catch (err) {
    console.error("[emit-failure]", (err as { message?: string })?.message ?? err);
  } finally {
    clearTimeout(watchdog);
    process.exit(0);
  }
}

// Run main() only when executed directly, not when imported.
import { fileURLToPath } from "node:url";
import { argv } from "node:process";
if (process.argv[1] && fileURLToPath(import.meta.url) === argv[1]) {
  void main();
}
