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
import { readFileSync, writeFileSync, existsSync, mkdirSync } from "fs";
import { join } from "path";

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

const repoDir = process.env.ORCHESTRA_REPO_DIR
  || (existsSync("/sandbox/repo/.git") ? "/sandbox/repo" : "/workspace");
const scratchDir = process.env.ORCHESTRA_SCRATCH_DIR || "/sandbox/.orchestra";
const scriptScratchDir = join(scratchDir, "scripts");
mkdirSync(scriptScratchDir, { recursive: true });

const WORKER_TIMEOUT_MS = parseInt(process.env.WORKER_TIMEOUT_MS ?? "600000");
const PROMPT_TIMEOUT_MS = parseInt(process.env.PROMPT_TIMEOUT_MS ?? "480000");
const JOB_IDLE_TIMEOUT_MS = parseInt(process.env.JOB_IDLE_TIMEOUT_MS ?? "300000");
const JOB_AUTONOMOUS_IDLE_MS = parseInt(process.env.JOB_AUTONOMOUS_IDLE_MS ?? "5000");
const JOB_WAITING_HUMAN_TIMEOUT_MS = parseInt(process.env.JOB_WAITING_HUMAN_TIMEOUT_MS ?? "86400000");
const JOB_AUTO_CONTINUE_MAX = parseInt(process.env.JOB_AUTO_CONTINUE_MAX ?? "3");
const autonomousMode = process.env.ORCHESTRA_AUTONOMOUS !== "false";

function resolveIdleTimeoutMs(needsHuman) {
  if (needsHuman) return JOB_WAITING_HUMAN_TIMEOUT_MS;
  if (autonomousMode) return JOB_AUTONOMOUS_IDLE_MS;
  return JOB_IDLE_TIMEOUT_MS;
}

const NEEDS_HUMAN_RE = /\[\[\[ORCHESTRA:NEEDS_HUMAN(?::([^\]]*))?\]\]\]/g;
const BLOCKING_UI = new Set(["confirm", "select", "input", "editor"]);

const SANDBOX_PATHS_DIRECTIVE = `SANDBOX PATHS (critical — do not mix repo and scratch):
- ${repoDir}: cloned git repo (pi cwd). Edit ONLY when delivering code or content the user wants committed to the repo.
- ${scratchDir}: Orchestra scratch — never committed or pushed.
- ${scriptScratchDir}: ephemeral helper scripts (batch orca, one-off automation). Write and run scripts here, NOT under the repo.
- PR drafts: ${join(scratchDir, "pr.md")} when you made repo changes worth merging.
- Do NOT add orchestration or batch scripts to the repo (e.g. no scripts/create-*-tasks.sh in the clone).`;

const AUTONOMOUS_DIRECTIVE = `ORCHESTRA AUTONOMOUS MODE — follow strictly:
- Do NOT ask the user clarifying questions in prose. Make reasonable decisions and proceed.
- When choosing file locations or similar ambiguities, pick the best option and implement it.
- Repo edits (${repoDir}): only for code/content deliverables the user wants in git. Orchestration scripts belong in ${scriptScratchDir}.
- Do NOT stop after exploration (ls, find, read, --help). Deliver what the user asked for: scripts written and executed, orca tasks created, edits made.
- Do NOT end with an empty message while work remains. If the user asked for N tasks/scripts, produce them before stopping.
- Do NOT run git commit, git push, or git checkout — Orchestra auto-commits and pushes repo file changes when the turn completes.
- If you made repo code changes, optionally write a PR description to ${join(scratchDir, "pr.md")} (first line as # title, body below). Never commit that file.
- If you are TRULY blocked and cannot proceed without a human decision, end your last message with exactly:
  [[[ORCHESTRA:NEEDS_HUMAN]]]
  Optionally include a short reason on the line above. Do not use this token unless genuinely blocked.`;

const ORCA_CLI_DIRECTIVE = `ORCHESTRA CLI (orca):
- The \`orca\` command is pre-installed at /usr/local/bin/orca with ORCA_TOKEN, ORCA_API_URL, ORCA_JOB_ID, and ORCA_PROJECT_ID injected.
- Use \`orca\` for task management and platform dogfooding — do NOT npm install or run src/Orchestra.Cli from the cloned repo.
- When the user asks to create tasks (fan-out, per-chapter, per-file, batch review, etc.), you MUST run \`orca task create\` for each item OR write and execute a script in ${scriptScratchDir} that calls it. Help/exploration alone does not satisfy the request.
- For chapter/file batch work: write a script under ${scriptScratchDir}/, loop paths, call \`orca task create --title "Review ch-NN ..." --description "<prompt with chapter path>" --mode auto-continue --role engineer\` (adjust role/mode as appropriate), then run it with bash.
- Include repo context in task descriptions: repo URL from \`orca whoami\`, primary branch as the user specified (e.g. master/main).
- Examples: \`orca whoami\`, \`orca task create --title "..." --description "..."\`, \`orca task list\`, \`orca task note --summary "..."\`, \`orca task complete --summary "..."\`.
- Run \`orca task --help\` for flags; prefer executing creates over reading help repeatedly.`;

function buildTaskNotesDirective() {
  const taskId = process.env.ORCA_TASK_ID;
  if (!taskId) return "";
  return `TASK NOTES (required before your final turn ends — task ${taskId}):
- Leave concrete findings: what you checked, pass/fail, file paths, gaps, whether a PR is needed.
- wait-for-human (default): \`orca task note --summary "findings..."\` — does NOT complete the task; a human reviews on the task board.
- auto-continue only: \`orca task complete --summary "what you did"\` — closes the task and unlocks dependents.
- Validation/audit work with NO code changes MUST still call \`orca task note\`.
- Optional: \`--artifact path-or-url\` for relevant files or links. Run \`orca task get ${taskId}\` to confirm mode.`;
}

function stripNeedsHumanToken(text) {
  if (!text) return text;
  return String(text).replace(NEEDS_HUMAN_RE, "").trim();
}

function detectNeedsHuman(text) {
  NEEDS_HUMAN_RE.lastIndex = 0;
  const match = NEEDS_HUMAN_RE.exec(text ?? "");
  if (!match) return { needsHuman: false, reason: null };
  return { needsHuman: true, reason: match[1]?.trim() || null };
}

function extractAssistantText(message) {
  if (!message) return "";
  if (typeof message.content === "string") return message.content;
  return (message.content ?? [])
    .filter((c) => c.type === "text")
    .map((c) => c.text || "")
    .join("");
}

function lastAssistantFromMessages(messages) {
  if (!Array.isArray(messages)) return "";
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i]?.role === "assistant") {
      return extractAssistantText(messages[i]);
    }
  }
  return "";
}

function classifyTurnOutcome({ lastAssistantText, pendingHitlCount, agentEndMessages }) {
  if (pendingHitlCount > 0) {
    return { needsHuman: true, reason: "HITL dialog pending", source: "hitl" };
  }
  const text = lastAssistantText || lastAssistantFromMessages(agentEndMessages);
  const { needsHuman, reason } = detectNeedsHuman(text);
  if (needsHuman) return { needsHuman: true, reason, source: "token" };
  return { needsHuman: false, reason: null, source: "none" };
}

/** Serialize pi tool stream chunks (avoids "[object Object]" in logs and model context). */
function formatToolChunk(value) {
  if (value == null) return "";
  if (typeof value === "string") return value;
  if (typeof value === "object") {
    if (Array.isArray(value.content)) {
      return value.content.map((c) => c.text ?? (typeof c === "string" ? c : JSON.stringify(c))).join("");
    }
    try {
      return JSON.stringify(value);
    } catch {
      return String(value);
    }
  }
  return String(value);
}

const sessionStats = {
  orcaTaskCreates: 0,
  orcaRuns: 0,
  filesWritten: 0,
  scratchFilesWritten: 0,
  turnCount: 0,
};

function isScratchPath(filePath) {
  if (!filePath) return false;
  const norm = String(filePath).replace(/\\/g, "/");
  const scratchNorm = scratchDir.replace(/\\/g, "/");
  return norm.startsWith(scratchNorm) || norm.includes("/.orchestra/");
}

function countOrcaTaskCreatesInOutput(resultText) {
  if (!resultText || !/Creating task|"id"\s*:\s*"[a-f0-9]{12}"/i.test(resultText)) return 0;
  return (resultText.match(/"id"\s*:\s*"[a-f0-9]{12}"/g) || []).length;
}

function recordToolDeliverable(toolName, args, resultText = "") {
  const name = (toolName || "").toLowerCase();
  if (name === "write" || name === "edit" || name === "patch") {
    const filePath = args?.path ?? args?.file ?? "";
    if (isScratchPath(filePath)) sessionStats.scratchFilesWritten++;
    else sessionStats.filesWritten++;
  }
  if (name !== "bash") return;
  const cmd = args?.command ?? args?.cmd ?? "";
  if (!/\borca\b/.test(cmd) && !countOrcaTaskCreatesInOutput(resultText)) return;
  sessionStats.orcaRuns++;
  if (/\borca\s+task\s+create\b/.test(cmd)) sessionStats.orcaTaskCreates++;
  else sessionStats.orcaTaskCreates += countOrcaTaskCreatesInOutput(resultText);
}

function isOrchestrationOnlyPrompt(userPrompt) {
  return /\borca\s+task|create\s+(one\s+)?(orca\s+)?task|task\s+per|per\s+chapter|fan.?out|batch.*task/i.test(userPrompt);
}

function parsePorcelainPaths(porcelain) {
  return porcelain.split("\n").filter(Boolean).map((line) => {
    const rest = line.slice(3).trim();
    const arrow = rest.indexOf(" -> ");
    return arrow >= 0 ? rest.slice(arrow + 4) : rest;
  });
}

function areEphemeralRepoChanges(paths) {
  if (paths.length === 0) return false;
  return paths.every((p) => /^scripts\/[^/]+\.(sh|bash|py|js|mjs)$/i.test(p));
}

function discardEphemeralRepoChanges() {
  git(["restore", "."]);
  gitTry(["clean", "-fd", "--", "scripts/"]);
}

function shouldAutoContinuePrompt(userPrompt, stats) {
  if (!autonomousMode || lastTurnNeedsHuman) return false;
  const wantsOrcaTasks = /\borca\s+task|create.*(task|orca)|task per|per chapter|fan.?out|batch.*task/i.test(userPrompt);
  const wantsScript = /\bscript\b/i.test(userPrompt);
  const hasDeliverables = stats.filesWritten > 0 || stats.scratchFilesWritten > 0 || stats.orcaTaskCreates > 0;
  const scriptDelivered = stats.scratchFilesWritten > 0 || stats.filesWritten > 0;
  
  // Retry if orca tasks were requested but not created
  if (wantsOrcaTasks && stats.orcaTaskCreates === 0) return true;
  // Retry if scripts were requested but not delivered
  if (wantsScript && !scriptDelivered && stats.orcaTaskCreates === 0) return true;
  // Retry if agent went silent while requesting tasks/scripts
  if (!lastAssistantText?.trim() && stats.turnCount >= 3 && (wantsOrcaTasks || wantsScript)) return true;
  
  // NEW: For general work (edits, expansions, refactoring), if agent has done exploration
  // (multiple turns) but NO deliverables (file writes/edits) yet, retry once more.
  // This catches cases where agent plans/reads but hasn't executed the actual work.
  const hasExplored = stats.turnCount >= 3;
  const noDeliverables = !hasDeliverables;
  const hasRelevantText = lastAssistantText?.trim()?.length > 20;
  if (hasExplored && noDeliverables && hasRelevantText) return true;
  
  return false;
}

function buildAutoContinueMessage(userPrompt) {
  const isEditWork = /expand|rewrite|refactor|fix|update|edit|change|modify|add|improve|enhance/i.test(userPrompt);
  const isScriptWork = /script/i.test(userPrompt);
  const isTaskWork = /orca\s+task|create.*task|task per|per chapter|fan.?out|batch/i.test(userPrompt);
  
  const parts = [
    "Continue and complete the user's request in full.",
    "Do not stop at exploration or help output. You must deliver working changes.",
  ];
  
  if (isEditWork) {
    parts.push(
      "You explored the codebase/content but have NOT made the actual changes yet.",
      "Now execute the edits, writes, or modifications needed to complete the request.",
      `Use edit, write, or patch tools to make changes to repo files (${repoDir}).`,
      "Verify your changes are correct before ending."
    );
  } else if (isScriptWork) {
    parts.push(
      `Write and execute the script(s) under ${scriptScratchDir}.`,
      "Do NOT add orchestration scripts to the repo itself."
    );
  } else if (isTaskWork) {
    parts.push(
      `Run \`orca task create\` for each item (or write and execute a script in ${scriptScratchDir} that does).`
    );
  }
  
  parts.push(
    "",
    "Original request:",
    userPrompt.slice(0, 2500)
  );
  
  return parts.join("\n");
}

function buildPrompt(userPrompt) {
  const parts = [SANDBOX_PATHS_DIRECTIVE];
  if (process.env.ORCHESTRA_AUTONOMOUS !== "false") parts.push(AUTONOMOUS_DIRECTIVE);
  const taskNotes = buildTaskNotesDirective();
  if (taskNotes) parts.push(taskNotes);
  if (process.env.ORCA_API_URL && process.env.ORCA_TOKEN) parts.push(ORCA_CLI_DIRECTIVE);
  parts.push(userPrompt);
  return parts.join("\n\n---\n\n");
}

log(`Job ${jobId} starting`);
log(`Prompt: ${prompt.length} chars`);
log(`Repo dir: ${repoDir}`);
log(`Scratch dir: ${scratchDir} (scripts → ${scriptScratchDir})`);
if (process.env.ORCA_API_URL && process.env.ORCA_TOKEN) {
  log(`Orca CLI: /usr/local/bin/orca (project=${process.env.ORCA_PROJECT_ID || "none"})`);
}
log(`Service Bus: ${sbEnabled ? "enabled" : "DISABLED (stdout only)"}`);

setTimeout(() => {
  logError(`Worker hard timeout after ${WORKER_TIMEOUT_MS}ms — draining gracefully`);
  void gracefulShutdown("worker hard timeout", 0);
}, WORKER_TIMEOUT_MS).unref();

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
const pendingHitl = new Map();
let idleWake = null;
let lastAssistantText = "";
// Last *non-empty* assistant text seen across all turns. Unlike lastAssistantText,
// this is never reset by the auto-continue / follow-up loops, so a later empty or
// no-op turn cannot wipe an earlier meaningful result out of the handoff summary.
let bestAssistantText = "";
let lastTurnNeedsHuman = false;
let timedOut = false;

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
  } else if (cmd.type === "hitl_response" && cmd.payload) {
    await respondToHitl(cmd.payload);
  } else if (cmd.type === "extension_ui_response" || cmd.type === "confirm_response" || cmd.type === "input_response") {
    await respondToHitl(cmd);
  } else if (cmd.type === "cancel") {
    await session?.abort();
  }
}

async function respondToHitl(payload) {
  const raw = payload?.type === "extension_ui_response" ? payload : payload;
  const id = raw.id || raw.requestId || [...pendingHitl.keys()].at(-1);
  if (!id) {
    logError("HITL response with no pending request id");
    return;
  }

  const response = { type: "extension_ui_response", id };
  if (raw.cancelled) response.cancelled = true;
  else if (raw.confirmed !== undefined) response.confirmed = raw.confirmed;
  else if (raw.value !== undefined) response.value = raw.value;
  else if (raw.type === "confirm_response") response.confirmed = raw.confirmed;
  else if (raw.type === "input_response") response.value = raw.value;

  pendingHitl.delete(id);
  log(`HITL response for ${id}`);

  let delivered = false;
  if (typeof session?.respondExtensionUi === "function") {
    await session.respondExtensionUi(response);
    delivered = true;
  } else if (session?.extensionUi && typeof session.extensionUi.respond === "function") {
    await session.extensionUi.respond(response);
    delivered = true;
  } else if (typeof session?.send === "function") {
    await session.send(response);
    delivered = true;
  }

  if (!delivered) {
    const fallback = response.value ?? (response.confirmed === true ? "Yes" : response.confirmed === false ? "No" : "");
    if (fallback) {
      log("HITL SDK API unavailable — queuing follow-up fallback");
      followUpQueue.push(String(fallback));
      wakeIdleWaiter();
    } else {
      logError("HITL SDK API unavailable and no fallback value");
    }
  }

  agentEnded = false;
  lastTurnNeedsHuman = true;
  await emit("worker.hitl_respond", { type: "worker.hitl_respond", jobId, requestId: id });
}

async function handleExtensionUiRequest(event) {
  const method = event.method || event.request?.type;
  const req = {
    type: "extension_ui_request",
    id: event.id,
    method,
    message: event.message ?? event.request?.message,
    title: event.title ?? event.request?.title,
    options: event.options,
    request: {
      type: method,
      id: event.id,
      message: event.message ?? event.request?.message,
      title: event.title ?? event.request?.title,
      options: event.options,
    },
  };
  if (method && BLOCKING_UI.has(method)) {
    pendingHitl.set(event.id, req);
    lastTurnNeedsHuman = true;
  }
  await emit("extension_ui_request", req);
}

function logContinuationTaskHint(reason) {
  if (!process.env.ORCA_API_URL || !process.env.ORCA_TOKEN) return;
  log(`Needs human input${reason ? `: ${reason}` : ""}. Continuation option: orca task create --title "Follow-up" --description "..." --mode wait-for-human`);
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
let lastPushedCommitSha = null;

function git(args) {
  try {
    return execFileSync("git", args, { cwd: repoDir, encoding: "utf8" }).trim();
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

function readPrDraft() {
  const prPath = join(scratchDir, "pr.md");
  if (!existsSync(prPath)) return null;
  const raw = readFileSync(prPath, "utf8").trim();
  if (!raw) return null;
  const lines = raw.split("\n");
  let title = null;
  let bodyStart = 0;
  if (lines[0]?.startsWith("# ")) {
    title = lines[0].slice(2).trim();
    bodyStart = 1;
    while (bodyStart < lines.length && !lines[bodyStart].trim()) bodyStart++;
  }
  const body = lines.slice(bodyStart).join("\n").trim();
  return { title, body: body || raw, raw };
}

function firstMeaningfulLine(text) {
  if (!text) return null;
  return text.split("\n").map(l => l.trim()).find(l => l.length > 0) ?? null;
}

function buildCommitMessage() {
  const prDraft = readPrDraft();
  const summary = stripNeedsHumanToken(bestAssistantText || lastAssistantText);
  const subject = prDraft?.title
    || firstMeaningfulLine(summary)
    || firstMeaningfulLine(prompt)?.slice(0, 100)
    || "Agent session completed";
  const parts = [`[orchestra:${jobId}] ${subject.replace(/\s+/g, " ").slice(0, 120)}`];
  if (summary && summary !== subject) parts.push("", summary.slice(0, 3000));
  const trunkRef = gitTry(["rev-parse", "--verify", `origin/${trunkBranch()}`]);
  if (trunkRef) {
    const diffStat = gitTry(["diff", "--stat", `${trunkRef}..HEAD`]);
    if (diffStat) parts.push("", diffStat);
  }
  return parts.join("\n");
}

function buildHandoffObject() {
  if (existsSync(`${repoDir}/.git`)) refreshRemoteRefs();
  const prDraft = readPrDraft();
  const trunkRef = gitTry(["rev-parse", "--verify", `origin/${trunkBranch()}`]);
  const commitsAheadOfTrunk = trunkRef
    ? parseInt(gitTry(["rev-list", "--count", `${trunkRef}..HEAD`]) ?? "0", 10)
    : null;
  const diffStat = trunkRef ? gitTry(["diff", "--stat", `${trunkRef}..HEAD`]) : null;
  const commitLog = trunkRef ? gitTry(["log", "--oneline", `${trunkRef}..HEAD`]) : null;
  
  // Build a structured agent summary instead of just lastAssistantText
  const summaryParts = [];
  if (commitsAheadOfTrunk && commitsAheadOfTrunk > 0) {
    summaryParts.push(`${commitsAheadOfTrunk} commit${commitsAheadOfTrunk === 1 ? "" : "s"} pushed to ${workBranch}`);
  }
  if (sessionStats?.filesWritten && sessionStats.filesWritten > 0) {
    summaryParts.push(`${sessionStats.filesWritten} file${sessionStats.filesWritten === 1 ? "" : "s"} written`);
  }
  if (sessionStats?.orcaTaskCreates && sessionStats.orcaTaskCreates > 0) {
    summaryParts.push(`${sessionStats.orcaTaskCreates} task${sessionStats.orcaTaskCreates === 1 ? "" : "s"} created`);
  }
  // Fallback to lastAssistantText if structured summary is empty
  const finalSummary = summaryParts.length > 0
    ? summaryParts.join("; ")
    : stripNeedsHumanToken(bestAssistantText || lastAssistantText) || "";
  
  return {
    jobId,
    workBranch,
    // Only set when we actually pushed — HEAD alone is trunk tip on no-op runs.
    commitSha: lastPushedCommitSha,
    commitsAheadOfTrunk,
    // Any successful push is PR-eligible; commitsAheadOfTrunk can be 0 when origin/main
    // ref is missing/stale at handoff even though orchestra/{jobId} was pushed.
    hasMergeableChanges: lastPushedCommitSha != null,
    summary: finalSummary,
    prTitle: prDraft?.title ?? null,
    prDescription: prDraft?.body || finalSummary || null,
    diffStat,
    commitLog,
  };
}

function writeHandoffFile(handoff) {
  try {
    mkdirSync(scratchDir, { recursive: true });
    writeFileSync(join(scratchDir, "handoff.json"), JSON.stringify(handoff, null, 2));
  } catch (err) {
    logError("Failed to write handoff.json", err);
  }
}

async function postTaskNoteIfNeeded(handoff) {
  const taskId = process.env.ORCA_TASK_ID;
  const apiUrl = process.env.ORCA_API_URL;
  const token = process.env.ORCA_TOKEN;
  const summary = handoff?.summary?.trim();
  if (!taskId || !apiUrl || !token || !summary) return;

  try {
    const res = await fetch(`${apiUrl.replace(/\/$/, "")}/api/tasks/${taskId}/note`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ summary, onlyIfEmpty: true }),
    });
    if (res.ok) {
      log(`Task notes synced to ${taskId} (handoff fallback)`);
    } else {
      const body = await res.text().catch(() => "");
      logError(`Task note fallback failed (${res.status}): ${body.slice(0, 200)}`);
    }
  } catch (err) {
    logError("Task note fallback request failed", err);
  }
}

function ensureCleanGitRemote() {
  if (!existsSync(`${repoDir}/.git`)) return;
  const base = process.env.REPO_URL
    ? stripGitCredentials(process.env.REPO_URL)
    : stripGitCredentials(git(["remote", "get-url", "origin"]));
  git(["remote", "set-url", "origin", base]);
}

function trunkBranch() {
  return process.env.REPO_BRANCH || "main";
}

function gitDiagnostics() {
  const currentBranch = gitTry(["branch", "--show-current"]) ?? "(detached)";
  const head = gitTry(["rev-parse", "--short", "HEAD"]) ?? "unknown";
  const trunk = trunkBranch();
  const trunkRef = gitTry(["rev-parse", "--verify", `origin/${trunk}`]);
  const remoteWorkRef = gitTry(["rev-parse", "--verify", `origin/${workBranch}`]);
  const aheadOfTrunk = trunkRef
    ? gitTry(["rev-list", "--count", `${trunkRef}..HEAD`]) ?? "0"
    : "?";
  return { currentBranch, head, trunk, aheadOfTrunk, remoteWorkRef: remoteWorkRef?.slice(0, 7) ?? "none" };
}

function refreshRemoteRefs() {
  const trunk = trunkBranch();
  gitTry(["fetch", "origin", trunk, "--depth=1", "--prune"]);
  gitTry(["fetch", "origin", workBranch, "--depth=20", "--prune"]);
}

function hasUnpushedCommits() {
  const localHead = git(["rev-parse", "HEAD"]);
  const remoteRef = gitTry(["rev-parse", "--verify", `origin/${workBranch}`]);
  if (!remoteRef) {
    const trunkRef = gitTry(["rev-parse", "--verify", `origin/${trunkBranch()}`]);
    if (!trunkRef) return true;
    const ahead = gitTry(["rev-list", "--count", `${trunkRef}..HEAD`]);
    return ahead !== "0";
  }
  return localHead !== remoteRef;
}

async function pushBranchIfChanged(reason = "session end") {
  if (!existsSync(`${repoDir}/.git`)) {
    const error = `No git repository in ${repoDir} — push skipped`;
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
  refreshRemoteRefs();

  try {
    let status = git(["status", "--porcelain"]);

    if (status && isOrchestrationOnlyPrompt(prompt)) {
      const paths = parsePorcelainPaths(status);
      if (areEphemeralRepoChanges(paths)) {
        log(`Orchestration-only job — discarding ephemeral repo script changes: ${paths.join(", ")}`);
        discardEphemeralRepoChanges();
        status = gitTry(["status", "--porcelain"]) ?? "";
      }
    }

    if (status) {
      const message = buildCommitMessage();
      log(`Committing ${status.split("\n").length} changed file(s) before push (${reason})`);
      git(["add", "-A"]);
      git(["commit", "-m", message]);
    }

    const head = git(["rev-parse", "HEAD"]);
    if (!status && lastPushedCommitSha && head === lastPushedCommitSha) {
      log(`Already pushed ${head.slice(0, 7)} (${reason}) — skipping`);
      return;
    }

    if (!status && !hasUnpushedCommits()) {
      const diag = gitDiagnostics();
      log(`No changes to push (${reason}) — branch=${diag.currentBranch} HEAD=${diag.head} aheadOfTrunk=${diag.aheadOfTrunk} origin/${workBranch}=${diag.remoteWorkRef}`);
      await emit("git.no-changes", {
        type: "git.no-changes",
        jobId,
        branch: workBranch,
        reason,
        ...diag,
      });
      return;
    }

    log(`Pushing branch ${workBranch} (${reason})...`);
    git(["push", "-u", "origin", `HEAD:${workBranch}`]);

    const commitSha = head;
    lastPushedCommitSha = commitSha;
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

// Run a single agent turn with a wall-clock cap. On timeout we ABORT the live
// session (instead of abandoning a still-running prompt) and mark the turn as
// needing a human, so the job pauses for follow-up rather than hard-failing.
// Returns true if the turn finished on its own, false if it was timed out.
async function runTurn(startPrompt, label) {
  let timer;
  const run = Promise.resolve().then(startPrompt);
  run.catch(() => {}); // swallow late rejection if the race already settled (e.g. after abort)
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(
      () => reject(new Error(`${label} timeout after ${PROMPT_TIMEOUT_MS}ms`)),
      PROMPT_TIMEOUT_MS,
    );
  });
  try {
    await Promise.race([run, timeout]);
    return true;
  } catch (err) {
    if (String(err?.message ?? "").includes("timeout")) {
      logError(`${label} exceeded ${PROMPT_TIMEOUT_MS}ms — aborting agent (job will pause, not fail)`);
      try { await session?.abort(); } catch (e) { logError("abort after timeout failed", e); }
      await flushAllStreams();
      lastTurnNeedsHuman = true;
      timedOut = true;
      await emit("worker.prompt_timeout", { type: "worker.prompt_timeout", jobId, label, timeoutMs: PROMPT_TIMEOUT_MS });
      return false;
    }
    throw err; // genuine error — let the outer handler fail the job
  } finally {
    clearTimeout(timer);
  }
}

// Idempotent graceful drain: abort the agent, flush streams, push the branch,
// write/emit the handoff, then exit. Used by the worker hard-timeout and the
// normal completion path so neither one loses work or skips the handoff.
let shuttingDown = false;
async function gracefulShutdown(reason, exitCode) {
  if (shuttingDown) return;
  shuttingDown = true;
  log(`Graceful shutdown (${reason})`);
  try { await session?.abort(); } catch {}
  try { await flushAllStreams(); } catch {}
  try { await pushBranchIfChanged(reason); } catch (e) { logError(`shutdown push failed (${reason})`, e); }
  try {
    const handoff = buildHandoffObject();
    writeHandoffFile(handoff);
    await postTaskNoteIfNeeded(handoff);
    await emit("job.handoff", { type: "job.handoff", ...handoff });
    await emit("worker.completed", { type: "worker.completed", jobId, handoff });
  } catch (e) {
    logError(`shutdown handoff failed (${reason})`, e);
  }
  await cleanup(exitCode);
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

  if (process.env.REPO_URL && !existsSync(`${repoDir}/.git`)) {
    const err = `No git repository at ${repoDir}. Check worker logs for clone/fetch errors.`;
    logError(err);
    await emit("worker.error", { type: "worker.error", jobId, error: err, phase: "startup" });
    await cleanup(1);
  }

  log("Creating pi agent session...");
  const authStorage = AuthStorage.create();
  const modelRegistry = ModelRegistry.create(authStorage);

  const result = await createAgentSession({
    sessionManager: SessionManager.inMemory(),
    cwd: repoDir,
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
          lastAssistantText = extractAssistantText(event.message);
          if (lastAssistantText && lastAssistantText.trim()) bestAssistantText = lastAssistantText;
          await emit("message_end", {
            type: "message_end",
            turnId: currentTurnId,
            message: event.message,
          });
        }
        break;

      case "extension_ui_request":
        await handleExtensionUiRequest(event);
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
        pendingToolOutput += formatToolChunk(event.partialResult ?? event.output ?? event.data);
        scheduleToolFlush();
        break;

      case "tool_execution_end": {
        await flushAllStreams();
        const streamed = formatToolChunk(pendingToolOutput);
        const resultText = streamed
          || formatToolChunk(event.result)
          || formatToolChunk(event.output);
        pendingToolOutput = "";
        recordToolDeliverable(currentToolName, currentToolArgs, resultText);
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

      case "agent_end": {
        await flushAllStreams();
        agentEnded = true;
        sessionStats.turnCount = currentTurnId;
        const outcome = classifyTurnOutcome({
          lastAssistantText,
          pendingHitlCount: pendingHitl.size,
          agentEndMessages: event.messages,
        });
        // Don't let an abort-triggered agent_end downgrade a pause we set on timeout.
        lastTurnNeedsHuman = outcome.needsHuman || timedOut;
        if (outcome.needsHuman) logContinuationTaskHint(outcome.reason);
        
        // Check if agent ended due to a recoverable error (e.g., 429, rate limit)
        const hasError = event.error || event.isError;
        if (hasError) {
          log(`Agent ended with error: ${event.error || event.errorMessage || "unknown"}. Treating as needs-human to allow retry/follow-up.`);
          lastTurnNeedsHuman = true;
        }
        
        const autonomousExit = autonomousMode && !outcome.needsHuman && !hasError;
        if (autonomousExit) {
          log(`Autonomous turn complete — exiting after ${JOB_AUTONOMOUS_IDLE_MS}ms idle grace`);
        }
        await emit("agent_end", {
          type: "agent_end",
          turnCount: currentTurnId,
          messageCount: event.messages?.length ?? 0,
          needsHuman: lastTurnNeedsHuman,
          autonomousExit,
          reason: outcome.reason,
          source: outcome.source,
          hasError,
          error: hasError ? (event.error || event.errorMessage) : undefined,
        });
        await pushBranchIfChanged("agent_end");
        break;
      }

      default:
        if (event.type?.includes?.("extension_ui")) {
          await handleExtensionUiRequest(event);
        }
        break;
    }
  });

  log("Running prompt...");
  const fullPrompt = buildPrompt(prompt);
  await runTurn(() => session.prompt(fullPrompt), "Prompt");

  log("Prompt completed ✓");

  let autoContinueAttempts = 0;
  while (
    autonomousMode &&
    !lastTurnNeedsHuman &&
    !timedOut &&
    autoContinueAttempts < JOB_AUTO_CONTINUE_MAX &&
    shouldAutoContinuePrompt(prompt, sessionStats)
  ) {
    autoContinueAttempts++;
    log(`Auto-continuing (${autoContinueAttempts}/${JOB_AUTO_CONTINUE_MAX}) — deliverable incomplete (orcaCreates=${sessionStats.orcaTaskCreates}, files=${sessionStats.filesWritten})`);
    agentEnded = false;
    lastAssistantText = "";
    const followUpText = buildAutoContinueMessage(prompt);
    await emit("user.message", { type: "user.message", content: followUpText, timestamp: Date.now(), autoContinue: true });
    await emit("worker.auto_continue", {
      type: "worker.auto_continue",
      jobId,
      attempt: autoContinueAttempts,
      reason: "incomplete_deliverable",
      stats: { ...sessionStats },
    });
    // The agent is idle after agent_end — use prompt() to actually start a new
    // turn. followUp() only delivers a queued message to a *streaming* agent and
    // would no-op here (the original cause of "completed with no output").
    await runTurn(() => session.prompt(followUpText), "Auto-continue");
    log("Auto-continue completed ✓");
    await pushBranchIfChanged("auto_continue");
  }

  // Stay alive for follow-up messages until idle timeout or worker timeout
  while (Date.now() - startTime < WORKER_TIMEOUT_MS - 5000) {
    const idleMs = resolveIdleTimeoutMs(lastTurnNeedsHuman);
    log(`Idle — waiting for follow-up (${Math.round(idleMs / 1000)}s, needsHuman=${lastTurnNeedsHuman}, autonomous=${autonomousMode})...`);
    const next = await waitForFollowUp(idleMs);
    if (!next) {
      log("Idle timeout — no follow-up received");
      break;
    }
    log(`Follow-up received (${next.length} chars)`);
    agentEnded = false;
    lastTurnNeedsHuman = false;
    timedOut = false;
    lastAssistantText = "";
    await emit("user.message", { type: "user.message", content: next, timestamp: Date.now() });
    await emit("worker.follow_up", { type: "worker.follow_up", jobId, textLength: next.length });
    // Idle session — start a fresh turn with prompt(), not followUp() (which no-ops
    // when the agent is not streaming).
    await runTurn(() => session.prompt(next), "Follow-up");
    log("Follow-up completed ✓");
    await pushBranchIfChanged("follow_up");
  }

  await gracefulShutdown("worker exit", 0);

} catch (err) {
  if (shuttingDown) {
    // Already draining via gracefulShutdown — don't double-emit a failure.
    await cleanup(1);
  } else {
    logError("Worker failed", err);
    await pushBranchIfChanged("worker error");
    await emit("worker.error", { type: "worker.error", jobId, error: redactSecrets(err?.message ?? String(err)) });
    await emit("shim_event", { event: "pi_exit", code: 1, jobId });
    await cleanup(1);
  }
}
