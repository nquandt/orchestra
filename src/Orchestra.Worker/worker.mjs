#!/usr/bin/env node
/**
 * Orchestra Worker — pi SDK Worker (Node.js ESM)
 *
 * Timeouts:
 *   WORKER_TIMEOUT_MS  - max total runtime (default 10min)
 *   PROMPT_TIMEOUT_MS  - max time for prompt (default 8min)
 */

import { createAgentSession, SessionManager, AuthStorage, ModelRegistry } from "@earendil-works/pi-coding-agent";
import { ServiceBusClient } from "@azure/service-bus";
import { readFileSync, existsSync } from "fs";

// ── Logging ───────────────────────────────────────────────────────────────────
const startTime = Date.now();
function log(msg, ...args) {
  const elapsed = ((Date.now() - startTime) / 1000).toFixed(1);
  console.log(`[worker +${elapsed}s] ${msg}`, ...args);
}
function logError(msg, err) {
  const elapsed = ((Date.now() - startTime) / 1000).toFixed(1);
  console.error(`[worker +${elapsed}s] ERROR: ${msg}`, err?.message ?? err ?? "");
  if (err?.stack) console.error(err.stack);
}

// ── Config ────────────────────────────────────────────────────────────────────
const jobId = process.env.JOB_ID;
if (!jobId) { logError("JOB_ID required"); process.exit(1); }

const promptFile = process.env.JOB_PROMPT_FILE;
const prompt = promptFile && existsSync(promptFile)
  ? readFileSync(promptFile, "utf8")
  : (process.env.JOB_PROMPT ?? "");
if (!prompt) { logError("JOB_PROMPT or JOB_PROMPT_FILE required"); process.exit(1); }

const sbConn = process.env.SERVICE_BUS_CONNECTION ?? "";
const sbEnabled = sbConn.includes('Endpoint=');

const WORKER_TIMEOUT_MS = parseInt(process.env.WORKER_TIMEOUT_MS ?? "600000");
const PROMPT_TIMEOUT_MS = parseInt(process.env.PROMPT_TIMEOUT_MS ?? "480000");

log(`Job ${jobId} starting`);
log(`Prompt: ${prompt.length} chars`);
log(`Service Bus: ${sbEnabled ? 'enabled' : 'DISABLED (stdout only)'}`);

// Hard timeout
setTimeout(() => { logError("Hard timeout"); process.exit(2); }, WORKER_TIMEOUT_MS).unref();

// ── Service Bus ───────────────────────────────────────────────────────────────
let sbClient, sender, receiver;

async function emit(eventType, data) {
  const payload = { jobId, eventType, data: typeof data === "string" ? data : JSON.stringify(data) };
  log(`→ emit: ${eventType}`);
  if (!sender) return;
  try {
    await sender.sendMessages({
      body: JSON.stringify(payload),
      applicationProperties: { jobId, eventType },
    });
  } catch (err) {
    logError(`SB publish failed for ${eventType}`, err);
  }
}

async function connectServiceBus() {
  if (!sbEnabled) return;
  log("Connecting to Service Bus...");
  const WebSocket = (await import('ws')).default;
  sbClient = new ServiceBusClient(sbConn, {
    webSocketOptions: { webSocket: WebSocket },
    retryOptions: { maxRetries: 2, retryDelayInMs: 2000, timeoutInMs: 15000 },
  });
  sender = sbClient.createSender("job-events");
  // Verify connection
  await sender.createMessageBatch();
  log("Service Bus connected ✓");

  // Commands listener (non-fatal if queue doesn't exist)
  try {
    receiver = sbClient.createReceiver("job-commands");
    receiver.subscribe({
      processMessage: async (msg) => {
        if ((msg.applicationProperties ?? {})["jobId"] !== jobId) {
          await receiver.abandonMessage(msg); return;
        }
        const cmd = typeof msg.body === "string" ? JSON.parse(msg.body) : msg.body;
        log(`← Command: ${cmd.type}`);
        if (cmd.type === "steer" && cmd.text) await session.steer(cmd.text);
        else if (cmd.type === "follow_up" && cmd.text) await session.followUp(cmd.text);
        else if (cmd.type === "cancel") await session.abort();
        await receiver.completeMessage(msg);
      },
      processError: async (args) => logError("cmd error", args.error),
    }, { autoCompleteMessages: false });
    log("Command listener ready ✓");
  } catch (err) {
    logError("job-commands subscription failed (non-fatal)", err);
  }
}

// ── Pi session ────────────────────────────────────────────────────────────────
let session;

// ── Cleanup ───────────────────────────────────────────────────────────────────
async function cleanup(exitCode) {
  log(`Cleaning up (exit=${exitCode})...`);
  try { if (receiver) await receiver.close(); } catch {}
  try { if (sender) await sender.close(); } catch {}
  try { if (sbClient) await sbClient.close(); } catch {}
  log(`Done. Runtime: ${((Date.now() - startTime) / 1000).toFixed(1)}s`);
  process.exit(exitCode);
}

// ── Main ──────────────────────────────────────────────────────────────────────
try {
  await connectServiceBus();
  await emit("worker.started", { jobId, promptLength: prompt.length });

  log("Creating pi agent session...");
  const authStorage = AuthStorage.create();
  const modelRegistry = ModelRegistry.create(authStorage);

  // Create session WITHOUT a model — extensions will load during creation
  // and register their models (pi-azure-foundry registers azure-foundry/* models)
  const result = await createAgentSession({
    sessionManager: SessionManager.inMemory(),
    cwd: "/workspace",
    authStorage,
    modelRegistry,
  });
  session = result.session;

  // After session creation, extensions have loaded. Find the azure-foundry model.
  const available = await modelRegistry.getAvailable();
  log(`Available models: ${available.map(m => `${m.provider}/${m.id}`).join(', ') || 'none'}`);

  const foundryModel = available.find(m => m.provider === 'azure-foundry' && m.id === 'gpt-4o')
    ?? available.find(m => m.provider === 'azure-foundry')
    ?? available[0];
  if (!foundryModel) throw new Error('No models available after extension load');

  log(`Setting model: ${foundryModel.provider}/${foundryModel.id}`);
  await session.setModel(foundryModel);

  // Log what model was selected
  log(`Pi session created ✓`);

  let eventCount = 0;
  session.subscribe(async (event) => {
    eventCount++;
    if (eventCount <= 5 || eventCount % 10 === 0) {
      log(`← pi event #${eventCount}: ${event.type}`);
    }
    await emit(event.type, event);
  });

  log("Running prompt...");
  const promptPromise = session.prompt(prompt);
  const timeoutPromise = new Promise((_, reject) =>
    setTimeout(() => reject(new Error(`Prompt timeout after ${PROMPT_TIMEOUT_MS}ms`)), PROMPT_TIMEOUT_MS)
  );
  await Promise.race([promptPromise, timeoutPromise]);

  log("Prompt completed ✓");
  await emit("worker.completed", { jobId });
  await cleanup(0);

} catch (err) {
  logError("Worker failed", err);
  await emit("worker.error", { jobId, error: err?.message ?? String(err) });
  await emit("shim_event", { event: "pi_exit", code: 1, jobId });
  await cleanup(1);
}
