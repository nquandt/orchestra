#!/usr/bin/env node
/**
 * Orchestra Worker — pi SDK Worker (Node.js ESM)
 *
 * Timeouts:
 *   WORKER_TIMEOUT_MS  - max total runtime (default 10min)
 *   PROMPT_TIMEOUT_MS  - max time waiting for prompt to complete (default 8min)
 *   SB_CONNECT_TIMEOUT - max time waiting for SB connection (default 30s)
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

const sbConn = process.env.SERVICE_BUS_CONNECTION;
if (!sbConn) { logError("SERVICE_BUS_CONNECTION required"); process.exit(1); }

const WORKER_TIMEOUT_MS  = parseInt(process.env.WORKER_TIMEOUT_MS  ?? "600000");  // 10min
const PROMPT_TIMEOUT_MS  = parseInt(process.env.PROMPT_TIMEOUT_MS  ?? "480000");  // 8min
const SB_CONNECT_TIMEOUT = parseInt(process.env.SB_CONNECT_TIMEOUT ?? "30000");   // 30s

const JOB_EVENTS_QUEUE   = "job-events";
const JOB_COMMANDS_QUEUE = "job-commands";

log(`Job ${jobId} starting`);
log(`Prompt length: ${prompt.length} chars`);
log(`Timeouts: worker=${WORKER_TIMEOUT_MS}ms prompt=${PROMPT_TIMEOUT_MS}ms`);
log(`Service Bus: ${sbConn.substring(0, 50)}...`);

// ── Hard timeout — kill the process if it runs too long ───────────────────────
const hardTimeout = setTimeout(() => {
  logError(`Hard timeout reached after ${WORKER_TIMEOUT_MS}ms — forcing exit`);
  process.exit(2);
}, WORKER_TIMEOUT_MS).unref();

// ── Service Bus ───────────────────────────────────────────────────────────────
let sbClient, sender, receiver;

function withTimeout(promise, ms, label) {
  return Promise.race([
    promise,
    new Promise((_, reject) =>
      setTimeout(() => reject(new Error(`Timeout after ${ms}ms: ${label}`)), ms)
    ),
  ]);
}

async function emit(eventType, data) {
  if (!sender) return;
  try {
    await sender.sendMessages({
      body: JSON.stringify({
        jobId,
        eventType,
        data: typeof data === "string" ? data : JSON.stringify(data),
      }),
      applicationProperties: { jobId, eventType },
    });
    log(`→ SB emit: ${eventType}`);
  } catch (err) {
    logError(`SB publish failed for ${eventType}`, err);
  }
}

async function connectServiceBus() {
  log("Connecting to Service Bus over WebSocket (port 443)...");
  const { default: WebSocket } = await import('ws');
  sbClient = new ServiceBusClient(sbConn, {
    webSocketOptions: { webSocket: WebSocket },
    retryOptions: { maxRetries: 3, retryDelayInMs: 2000, timeoutInMs: 30000 },
  });
  sender = sbClient.createSender(JOB_EVENTS_QUEUE);

  // Verify connection with a timeout
  await withTimeout(
    sender.createMessageBatch(),
    SB_CONNECT_TIMEOUT,
    "Service Bus connection"
  );
  log("Service Bus connected ✓");

  // Subscribe to job-commands
  try {
    receiver = sbClient.createReceiver(JOB_COMMANDS_QUEUE);
    receiver.subscribe({
      processMessage: async (msg) => {
        if ((msg.applicationProperties ?? {})["jobId"] !== jobId) {
          await receiver.abandonMessage(msg);
          return;
        }
        const cmd = typeof msg.body === "string" ? JSON.parse(msg.body) : msg.body;
        log(`← Command received: ${cmd.type}`);
        if      (cmd.type === "steer"     && cmd.text) await session.steer(cmd.text);
        else if (cmd.type === "follow_up" && cmd.text) await session.followUp(cmd.text);
        else if (cmd.type === "cancel")                await session.abort();
        await receiver.completeMessage(msg);
      },
      processError: async (args) => {
        logError("Command receiver error", args.error);
      },
    }, { autoCompleteMessages: false });
    log("Command receiver subscribed ✓");
  } catch (err) {
    logError("Could not subscribe to job-commands (non-fatal)", err);
  }
}

// ── Pi session ────────────────────────────────────────────────────────────────
let session;

async function createSession() {
  log("Creating pi agent session...");
  log(`CWD: /workspace, SessionManager: inMemory`);

  const authStorage = AuthStorage.create();
  const modelRegistry = ModelRegistry.create(authStorage);

  // Find the first available model (registered by pi-azure-foundry extension)
  const available = await modelRegistry.getAvailable();
  log(`Available models: ${available.map(m => `${m.provider}/${m.model?.id}`).join(', ') || 'none'}`);

  const model = available[0];
  if (!model) {
    throw new Error('No models available. Check pi-azure-foundry config.');
  }
  log(`Using model: ${model.provider}/${model.model?.id}`);

  const result = await createAgentSession({
    sessionManager: SessionManager.inMemory(),
    cwd: "/workspace",
    authStorage,
    modelRegistry,
    model: model.model,
  });

  let eventCount = 0;
  session.subscribe(async (event) => {
    eventCount++;
    log(`← pi event #${eventCount}: ${event.type}`);
    await emit(event.type, event);
  });

  log("Pi session created ✓");
}

// ── Cleanup ───────────────────────────────────────────────────────────────────
async function cleanup(exitCode) {
  log(`Cleaning up (exit=${exitCode})...`);
  clearTimeout(hardTimeout);
  try { if (receiver) await receiver.close(); } catch {}
  try { if (sender)   await sender.close();   } catch {}
  try { if (sbClient) await sbClient.close(); } catch {}
  log(`Done. Total runtime: ${((Date.now() - startTime) / 1000).toFixed(1)}s`);
  process.exit(exitCode);
}

// ── Main ──────────────────────────────────────────────────────────────────────
try {
  await connectServiceBus();
  await emit("worker.started", { jobId, promptLength: prompt.length });

  await createSession();

  log(`Running prompt...`);
  await withTimeout(
    session.prompt(prompt),
    PROMPT_TIMEOUT_MS,
    "session.prompt()"
  );

  log("Prompt completed ✓");
  await emit("worker.completed", { jobId });
  await cleanup(0);

} catch (err) {
  logError("Worker failed", err);
  await emit("worker.error",  { jobId, error: err?.message ?? String(err) });
  await emit("shim_event",    { event: "pi_exit", code: 1, jobId });
  await cleanup(1);
}
