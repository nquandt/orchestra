/**
 * Orchestra Worker — TypeScript SDK Worker (Bun)
 *
 * Uses the pi SDK directly instead of the WebSocket shim pattern.
 * Publishes all events to Azure Service Bus, subscribes to job-commands for steering.
 *
 * Required env vars:
 *   JOB_ID, JOB_PROMPT (or JOB_PROMPT_FILE), SERVICE_BUS_CONNECTION
 *   REPO_URL, REPO_BRANCH, FOUNDRY_RESOURCE_ID, FOUNDRY_PROJECT_ID,
 *   FOUNDRY_AUTH_TYPE, FOUNDRY_API_KEY
 */

import { createAgentSession, SessionManager } from "@earendil-works/pi-coding-agent";
import { ServiceBusClient, type ServiceBusMessage } from "@azure/service-bus";

// ── Config ────────────────────────────────────────────────────────────────────
const jobId = process.env.JOB_ID;
if (!jobId) { console.error("[worker] JOB_ID required"); process.exit(1); }

// Prompt may be written to a file to avoid env var size limits
let prompt: string;
const promptFile = process.env.JOB_PROMPT_FILE;
if (promptFile) {
  const file = Bun.file(promptFile);
  prompt = await file.text();
} else {
  prompt = process.env.JOB_PROMPT ?? "";
}
if (!prompt) { console.error("[worker] JOB_PROMPT or JOB_PROMPT_FILE required"); process.exit(1); }

const sbConn = process.env.SERVICE_BUS_CONNECTION;
if (!sbConn) { console.error("[worker] SERVICE_BUS_CONNECTION required"); process.exit(1); }

const JOB_EVENTS_QUEUE = "job-events";
const JOB_COMMANDS_QUEUE = "job-commands";

console.log(`[worker] Starting job ${jobId}`);

// ── Service Bus setup ─────────────────────────────────────────────────────────
const sbClient = new ServiceBusClient(sbConn);
const sender = sbClient.createSender(JOB_EVENTS_QUEUE);

async function emit(eventType: string, data: unknown): Promise<void> {
  const msg: ServiceBusMessage = {
    body: JSON.stringify({
      jobId,
      eventType,
      data: typeof data === "string" ? data : JSON.stringify(data),
    }),
    // sessionId allows the commands queue to filter by job
    sessionId: jobId,
    applicationProperties: { jobId, eventType },
  };
  try {
    await sender.sendMessages(msg);
  } catch (err) {
    // Non-fatal — log and continue
    console.error("[worker] SB publish error:", err);
  }
}

// ── Pi session ────────────────────────────────────────────────────────────────
console.log("[worker] Creating pi agent session...");

const { session } = await createAgentSession({
  sessionManager: SessionManager.inMemory(),
  cwd: "/workspace",
});

// Forward all pi SDK events to Service Bus
session.subscribe(async (event: any) => {
  await emit(event.type, event);
});

// ── Job-commands subscriber ───────────────────────────────────────────────────
// Use a non-session receiver on the shared job-commands queue,
// filtering by applicationProperties.jobId
// (Session-enabled receivers require Service Bus Premium — use property filter instead)
const receiver = sbClient.createReceiver(JOB_COMMANDS_QUEUE);

const commandHandler = receiver.subscribe(
  {
    processMessage: async (msg) => {
      const props = msg.applicationProperties ?? {};
      // Only handle commands for our job
      if (props["jobId"] !== jobId) {
        // Abandon so another receiver can pick it up, or it times out
        await receiver.abandonMessage(msg);
        return;
      }
      let cmd: { type: string; text?: string };
      try {
        cmd = typeof msg.body === "string" ? JSON.parse(msg.body) : msg.body;
      } catch {
        await receiver.completeMessage(msg);
        return;
      }
      console.log(`[worker] Received command: ${cmd.type}`);
      switch (cmd.type) {
        case "steer":
          if (cmd.text) await session.steer(cmd.text);
          break;
        case "follow_up":
          if (cmd.text) await session.followUp(cmd.text);
          break;
        case "cancel":
          await session.abort();
          break;
        default:
          console.warn(`[worker] Unknown command type: ${cmd.type}`);
      }
      await receiver.completeMessage(msg);
    },
    processError: async (err) => {
      console.error("[worker] Command receiver error:", err.error);
    },
  },
  { autoCompleteMessages: false }
);

// ── Run the agent ─────────────────────────────────────────────────────────────
await emit("worker.started", { jobId, message: "Worker started" });

try {
  console.log("[worker] Sending prompt to pi...");
  await session.prompt(prompt);
  console.log("[worker] Prompt completed");
  await emit("worker.completed", { jobId, message: "Worker completed successfully" });
} catch (err: any) {
  console.error("[worker] Prompt error:", err);
  await emit("worker.error", { jobId, error: err?.message ?? String(err) });
  // Ensure the error surfaces as a shim_event so existing Processor logic still catches it
  await emit("shim_event", { event: "pi_exit", code: 1, jobId });
  await cleanup(1);
}

await cleanup(0);

// ── Cleanup ───────────────────────────────────────────────────────────────────
async function cleanup(exitCode: number): Promise<never> {
  try {
    await commandHandler.close();
    await receiver.close();
    await sender.close();
    await sbClient.close();
  } catch (e) {
    console.error("[worker] Cleanup error:", e);
  }
  process.exit(exitCode);
}
