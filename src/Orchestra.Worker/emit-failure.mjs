#!/usr/bin/env node
/**
 * Report entrypoint / pre-worker failures to Service Bus so the Processor
 * can mark the job Failed and delete the sandbox.
 */
import { ServiceBusClient } from "@azure/service-bus";

const jobId = process.env.JOB_ID;
const sbConn = process.env.SERVICE_BUS_CONNECTION;
const error = process.argv.slice(2).join(" ").trim() || "Worker startup failed";
const phase = process.env.ORCHESTRA_FAILURE_PHASE || "entrypoint";

if (!jobId || !sbConn) {
  console.error("[emit-failure] missing JOB_ID or SERVICE_BUS_CONNECTION — skipping SB report");
  process.exit(0);
}

async function emit(sender, eventType, data) {
  const payload = { jobId, eventType, data: JSON.stringify(data) };
  await sender.sendMessages({
    body: JSON.stringify(payload),
    applicationProperties: { jobId, eventType },
  });
}

async function main() {
  const WebSocket = (await import("ws")).default;
  const client = new ServiceBusClient(sbConn, {
    webSocketOptions: { webSocket: WebSocket },
    retryOptions: { maxRetries: 2, retryDelayInMs: 2000, timeoutInMs: 15000 },
  });
  const sender = client.createSender("job-events");
  await emit(sender, "worker.error", { type: "worker.error", jobId, error, phase });
  await sender.close();
  await client.close();
  console.log(`[emit-failure] reported startup failure for job ${jobId}`);
}

const watchdog = setTimeout(() => {
  console.error("[emit-failure] timed out reporting to Service Bus");
  process.exit(0);
}, 20000);
watchdog.unref();

main()
  .catch((err) => console.error("[emit-failure]", err?.message ?? err))
  .finally(() => {
    clearTimeout(watchdog);
    process.exit(0);
  });
