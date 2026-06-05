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
import { execFileSync } from "child_process";
import { readFileSync, existsSync } from "fs";

// ── Logging ───────────────────────────────────────────────────────────────────
const startTime = Date.now();
const STREAM_FLUSH_MS = 150;

function formatLine(msg, ...args) {
  const elapsed = ((Date.now() - startTime) / 1000).toFixed(1);
  const extra = args.length ? " " + args.map(a => (typeof a === "string" ? a : JSON.stringify(a))).join(" ") : "";
  return `[worker +${elapsed}s] ${msg}${extra}`;
}

let logSenderReady = false;
const pendingLogs = [];

/** Strip userinfo from https git URLs so PATs are never double-embedded. */
function stripGitCredentials(url) {
  return String(url).replace(/^https:\/\/[^@/]+@/i, "https://");
}

function redactSecrets(text) {
  if (text == null) return text;
  return String(text)
    .replace(/github_pat_[A-Za-z0-9_]+/g, "github_pat_[REDACTED]")
    .replace(/ghp_[A-Za-z0-9]+/g, "ghp_[REDACTED]")
    .replace(/gho_[A-Za-z0-9]+/g, "gho_[REDACTED]")
    .replace(/https:\/\/x-access-token:[^@\s/]+@/gi, "https://x-access-token:[REDACTED]@")
    .replace(/https:\/\/pat:[^@\s/]+@/gi, "https://pat:[REDACTED]@");
}

async function emitLog(line, level = "info") {
  const payload = { type: "agent_log", message: redactSecrets(line), level, timestamp: Date.now() };
  if (!logSenderReady) {
    pendingLogs.push(payload);
    return;
  }
  await emit("agent_log", payload);
}

function log(msg, ...args) {
  const line = formatLine(msg, ...args);
  console.log(line);
  void emitLog(line);
}

function logError(msg, err) {
  const line = redactSecrets(formatLine(`ERROR: ${msg}`, err?.message ?? err ?? ""));
  console.error(line);
  if (err?.stack) console.error(redactSecrets(err.stack));
  void emitLog(line, "error");
}

async function flushPendingLogs() {
  logSenderReady = true;
  for (const payload of pendingLogs) await emit("agent_log", payload);
  pendingLogs.length = 0;
}

async function emitEntrypointLogs() {
  const logFile = "/tmp/orchestra.log";
  if (!existsSync(logFile)) return;
  const seen = new Set();
  for (const line of readFileSync(logFile, "utf8").split("\n")) {
    if (!line.trim() || seen.has(line)) continue;
    seen.add(line);
    await emit("agent_log", {
      type: "agent_log",
      message: redactSecrets(line),
      level: "info",
      source: "entrypoint",
      timestamp: Date.now(),
    });
  }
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
const sbEnabled = sbConn.includes("Endpoint=");

const WORKER_TIMEOUT_MS = parseInt(process.env.WORKER_TIMEOUT_MS ?? "600000");
const PROMPT_TIMEOUT_MS = parseInt(process.env.PROMPT_TIMEOUT_MS ?? "480000");
const JOB_IDLE_TIMEOUT_MS = parseInt(process.env.JOB_IDLE_TIMEOUT_MS ?? "300000");

const AUTONOMOUS_DIRECTIVE = `ORCHESTRA AUTONOMOUS MODE — follow strictly:
- Do NOT ask the user clarifying questions. Make reasonable decisions and proceed.
- When choosing file locations or similar ambiguities, pick the best option and implement it.
- Write files and commit-worthy changes; do not only propose plans unless truly blocked.`;

function buildPrompt(userPrompt) {
  if (process.env.ORCHESTRA_AUTONOMOUS === "false") return userPrompt;
  return `${AUTONOMOUS_DIRECTIVE}\n\n---\n\n${userPrompt}`;
}

log(`Job ${jobId} starting`);
log(`Prompt: ${prompt.length} chars`);
log(`Service Bus: ${sbEnabled ? "enabled" : "DISABLED (stdout only)"}`);

setTimeout(() => { logError("Hard timeout"); process.exit(2); }, WORKER_TIMEOUT_MS).unref();

// ── Service Bus ───────────────────────────────────────────────────────────────
let sbClient, sender, receiver;

async function emit(eventType, data) {
  const payload = { jobId, eventType, data: typeof data === "string" ? data : JSON.stringify(data) };
  if (eventType !== "agent_log" && eventType !== "message_update" && eventType !== "tool_execution_update") {
    console.log(formatLine(`→ emit: ${eventType}`));
  }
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
  const WebSocket = (await import("ws")).default;
  sbClient = new ServiceBusClient(sbConn, {
    webSocketOptions: { webSocket: WebSocket },
    retryOptions: { maxRetries: 2, retryDelayInMs: 2000, timeoutInMs: 15000 },
  });
  sender = sbClient.createSender("job-events");
  await sender.createMessageBatch();
  log("Service Bus connected ✓");
  await flushPendingLogs();
  await emitEntrypointLogs();

  try {
    receiver = sbClient.createReceiver("job-commands");
    receiver.subscribe({
      processMessage: async (msg) => {
        if ((msg.applicationProperties ?? {})["jobId"] !== jobId) {
          await receiver.abandonMessage(msg); return;
        }
        const cmd = typeof msg.body === "string" ? JSON.parse(msg.body) : msg.body;
        log(`← Command: ${cmd.type}`);
        await handleJobCommand(cmd);
        await receiver.completeMessage(msg);
      },
      processError: async (args) => logError("cmd error", args.error),
    }, { autoCompleteMessages: false });
    log("Command listener ready ✓");
  } catch (err) {
    logError("job-commands subscription failed (non-fatal)", err);
  }
}

// ── Follow-up queue (while worker idle after a turn) ──────────────────────────
const followUpQueue = [];
let idleWake = null;

function wakeIdleWaiter() {
  if (idleWake) {
    const wake = idleWake;
    idleWake = null;
    wake();
  }
}

function waitForFollowUp(ms) {
  return new Promise((resolve) => {
    if (followUpQueue.length > 0) {
      resolve(followUpQueue.shift());
      return;
    }
    const timer = setTimeout(() => {
      idleWake = null;
      resolve(null);
    }, ms);
    idleWake = () => {
      clearTimeout(timer);
      resolve(followUpQueue.shift() ?? null);
    };
  });
}

async function handleJobCommand(cmd) {
  if (cmd.type === "steer" && cmd.text && session?.isStreaming) {
    await session.steer(cmd.text);
  } else if (cmd.type === "follow_up" && cmd.text) {
    followUpQueue.push(cmd.text);
    wakeIdleWaiter();
  } else if (cmd.type === "cancel") {
    await session?.abort();
  }
}

// ── Pi session ────────────────────────────────────────────────────────────────
let session;

// ── Stream throttling (text + tool output) ────────────────────────────────────
let pendingTextDelta = "";
let textFlushTimer = null;
let pendingToolOutput = "";
let toolFlushTimer = null;

async function flushTextDelta() {
  textFlushTimer = null;
  if (!pendingTextDelta) return;
  const delta = pendingTextDelta;
  pendingTextDelta = "";
  await emit("message_update", {
    type: "message_update",
    turnId: currentTurnId,
    assistantMessageEvent: { type: "text_delta", delta },
    message: { role: "assistant", model: assistantModel },
  });
}

function scheduleTextFlush() {
  if (textFlushTimer) return;
  textFlushTimer = setTimeout(() => { void flushTextDelta(); }, STREAM_FLUSH_MS);
}

async function flushToolOutput() {
  toolFlushTimer = null;
  if (!pendingToolOutput || !currentToolCallId) return;
  const chunk = pendingToolOutput;
  pendingToolOutput = "";
  await emit("tool_execution_update", {
    type: "tool_execution_update",
    toolCallId: currentToolCallId,
    toolName: currentToolName,
    partialResult: chunk,
  });
}

function scheduleToolFlush() {
  if (toolFlushTimer) return;
  toolFlushTimer = setTimeout(() => { void flushToolOutput(); }, STREAM_FLUSH_MS);
}

async function flushAllStreams() {
  if (textFlushTimer) { clearTimeout(textFlushTimer); textFlushTimer = null; }
  if (toolFlushTimer) { clearTimeout(toolFlushTimer); toolFlushTimer = null; }
  await flushTextDelta();
  await flushToolOutput();
}

// ── Git push ──────────────────────────────────────────────────────────────────
const workBranch = process.env.ORCHESTRA_BRANCH || `orchestra/${jobId}`;

function git(args) {
  try {
    return execFileSync("git", args, { cwd: "/workspace", encoding: "utf8" }).trim();
  } catch (err) {
    const stderr = err.stderr?.toString?.() ?? "";
    const msg = redactSecrets([err.message, stderr].filter(Boolean).join("\n"));
    throw new Error(msg);
  }
}

function gitTry(args) {
  try {
    return git(args);
  } catch {
    return null;
  }
}

function ensureCleanGitRemote() {
  if (!existsSync("/workspace/.git")) return;
  const base = process.env.REPO_URL
    ? stripGitCredentials(process.env.REPO_URL)
    : stripGitCredentials(git(["remote", "get-url", "origin"]));
  git(["remote", "set-url", "origin", base]);
}

function localAheadOfRemote(branch) {
  const localHead = git(["rev-parse", "HEAD"]);
  const remoteRef = gitTry(["rev-parse", "--verify", `origin/${branch}`]);
  if (!remoteRef) return true;
  return localHead !== remoteRef;
}

async function pushBranchIfChanged(reason = "session end") {
  if (!existsSync("/workspace/.git")) {
    const error = "No git repository in /workspace — push skipped";
    log(error);
    await emit("git.push-failed", {
      type: "git.push-failed",
      jobId,
      branch: workBranch,
      error,
      reason,
    });
    return;
  }

  // Use ~/.git-credentials (configured in entrypoint) — never embed PAT in remote URL
  ensureCleanGitRemote();

  try {
    const status = git(["status", "--porcelain"]);
    let committed = false;

    if (status) {
      const summary = prompt.split("\n").find(l => l.trim())?.trim().slice(0, 120) || "Agent session completed";
      const message = `[orchestra:${jobId}] ${summary}`;
      log(`Committing ${status.split("\n").length} changed file(s) before push (${reason})`);
      git(["add", "-A"]);
      git(["commit", "-m", message]);
      committed = true;
    }

    if (!committed && !localAheadOfRemote(workBranch)) {
      log(`No changes to push (${reason})`);
      await emit("git.no-changes", {
        type: "git.no-changes",
        jobId,
        branch: workBranch,
        reason,
      });
      return;
    }

    log(`Pushing branch ${workBranch} (${reason})...`);
    git(["push", "-u", "origin", `HEAD:${workBranch}`]);

    const commitSha = git(["rev-parse", "HEAD"]);
    log(`Pushed ${workBranch} (${commitSha})`);
    await emit("git.branch-pushed", {
      type: "git.branch-pushed",
      jobId,
      branch: workBranch,
      commitSha,
      reason,
    });
  } catch (err) {
    const msg = redactSecrets(err?.message ?? String(err));
    const hint = msg.includes("403") || msg.includes("Write access") || msg.includes("Authentication failed")
      ? " — verify PAT has repo write access (GitHub: contents:write or classic repo scope; ADO: Code Read & Write)"
      : "";
    logError(`Git push failed (${reason})`, { message: msg });
    await emit("git.push-failed", {
      type: "git.push-failed",
      jobId,
      branch: workBranch,
      error: msg + hint,
      reason,
    });
  }
}

// ── Cleanup ───────────────────────────────────────────────────────────────────
async function cleanup(exitCode) {
  log(`Cleaning up (exit=${exitCode})...`);
  try { if (receiver) await receiver.close(); } catch {}
  try { if (sender) await sender.close(); } catch {}
  try { if (sbClient) await sbClient.close(); } catch {}
  log(`Done. Runtime: ${((Date.now() - startTime) / 1000).toFixed(1)}s`);
  process.exit(exitCode);
}

// ── Session state ─────────────────────────────────────────────────────────────
let currentTurnId = 0;
let assistantModel = "";
let currentToolName = "";
let currentToolArgs = {};
let currentToolCallId = "";
let eventCount = 0;
let agentEnded = false;

// ── Main ──────────────────────────────────────────────────────────────────────
try {
  await connectServiceBus();

  log("Creating pi agent session...");
  const authStorage = AuthStorage.create();
  const modelRegistry = ModelRegistry.create(authStorage);

  const result = await createAgentSession({
    sessionManager: SessionManager.inMemory(),
    cwd: "/workspace",
    authStorage,
    modelRegistry,
  });
  session = result.session;

  const available = await modelRegistry.getAvailable();
  log(`Available models: ${available.map(m => `${m.provider}/${m.id}`).join(", ") || "none"}`);

  const requestedModel = process.env.JOB_MODEL || "gpt-4o";
  const foundryModel = available.find(m => m.provider === "azure-foundry" && m.id === requestedModel)
    ?? available.find(m => m.provider === "azure-foundry")
    ?? available[0];
  if (!foundryModel) throw new Error("No models available after extension load");

  log(`Setting model: ${foundryModel.provider}/${foundryModel.id} (requested: ${requestedModel})`);
  await session.setModel(foundryModel);

  await emit("worker.started", {
    type: "worker.started",
    jobId,
    promptLength: prompt.length,
    model: `${foundryModel.provider}/${foundryModel.id}`,
  });

  log("Pi session created ✓");

  session.subscribe(async (event) => {
    if (agentEnded) return;
    eventCount++;
    console.log(formatLine(`← pi #${eventCount}: ${event.type}`));

    switch (event.type) {

      case "turn_start":
        await flushAllStreams();
        currentTurnId++;
        assistantModel = "";
        await emit("turn_start", { type: "turn_start", turnId: currentTurnId, timestamp: Date.now() });
        break;

      case "turn_end":
        await flushAllStreams();
        await emit("turn_end", { type: "turn_end", turnId: currentTurnId, timestamp: Date.now() });
        break;

      case "message_update": {
        const ame = event.assistantMessageEvent;
        if (!ame) break;
        const m = ame.partial?.model || event.message?.model;
        if (m) assistantModel = m;
        if (ame.type === "text_delta" && ame.delta) {
          pendingTextDelta += ame.delta;
          scheduleTextFlush();
        }
        break;
      }

      case "message_end":
        await flushAllStreams();
        if (event.message?.role === "assistant") {
          await emit("message_end", {
            type: "message_end",
            turnId: currentTurnId,
            message: event.message,
          });
        }
        break;

      case "tool_execution_start":
        await flushAllStreams();
        currentToolCallId = event.toolCallId || `tool-${eventCount}`;
        currentToolName = event.toolName || event.tool?.name || event.name || "unknown";
        currentToolArgs = event.args ?? event.tool?.input ?? {};
        pendingToolOutput = "";
        await emit("tool_execution_start", {
          type: "tool_execution_start",
          turnId: currentTurnId,
          toolCallId: currentToolCallId,
          toolName: currentToolName,
          args: currentToolArgs,
          timestamp: Date.now(),
        });
        break;

      case "tool_execution_update":
        pendingToolOutput += event.partialResult ?? event.output ?? event.data ?? "";
        scheduleToolFlush();
        break;

      case "tool_execution_end": {
        await flushAllStreams();
        const resultText = pendingToolOutput
          || (typeof event.result === "string" ? event.result : event.result != null ? JSON.stringify(event.result) : "")
          || event.output || "";
        pendingToolOutput = "";
        await emit("tool_execution_end", {
          type: "tool_execution_end",
          turnId: currentTurnId,
          toolCallId: event.toolCallId || currentToolCallId,
          toolName: event.toolName || currentToolName,
          result: resultText,
          isError: event.isError || false,
          timestamp: Date.now(),
        });
        currentToolName = "";
        currentToolCallId = "";
        break;
      }

      case "agent_end":
        await flushAllStreams();
        agentEnded = true;
        await emit("agent_end", {
          type: "agent_end",
          turnCount: currentTurnId,
          messageCount: event.messages?.length ?? 0,
        });
        await pushBranchIfChanged("agent_end");
        break;
    }
  });

  log("Running prompt...");
  const fullPrompt = buildPrompt(prompt);
  const promptPromise = session.prompt(fullPrompt);
  const timeoutPromise = new Promise((_, reject) =>
    setTimeout(() => reject(new Error(`Prompt timeout after ${PROMPT_TIMEOUT_MS}ms`)), PROMPT_TIMEOUT_MS)
  );
  await Promise.race([promptPromise, timeoutPromise]);

  log("Prompt completed ✓");

  // Stay alive for follow-up messages until idle timeout or worker timeout
  while (Date.now() - startTime < WORKER_TIMEOUT_MS - 5000) {
    log(`Idle — waiting for follow-up (${JOB_IDLE_TIMEOUT_MS / 1000}s)...`);
    const next = await waitForFollowUp(JOB_IDLE_TIMEOUT_MS);
    if (!next) {
      log("Idle timeout — no follow-up received");
      break;
    }
    log(`Follow-up received (${next.length} chars)`);
    agentEnded = false;
    await emit("user.message", { type: "user.message", content: next, timestamp: Date.now() });
    await emit("worker.follow_up", { type: "worker.follow_up", jobId, textLength: next.length });
    const followUpPromise = session.followUp(next);
    const followUpTimeout = new Promise((_, reject) =>
      setTimeout(() => reject(new Error(`Follow-up timeout after ${PROMPT_TIMEOUT_MS}ms`)), PROMPT_TIMEOUT_MS)
    );
    await Promise.race([followUpPromise, followUpTimeout]);
    log("Follow-up completed ✓");
    await pushBranchIfChanged("follow_up");
  }

  await pushBranchIfChanged("worker exit");
  await emit("worker.completed", { type: "worker.completed", jobId });
  await cleanup(0);

} catch (err) {
  logError("Worker failed", err);
  await pushBranchIfChanged("worker error");
  await emit("worker.error", { type: "worker.error", jobId, error: redactSecrets(err?.message ?? String(err)) });
  await emit("shim_event", { event: "pi_exit", code: 1, jobId });
  await cleanup(1);
}
