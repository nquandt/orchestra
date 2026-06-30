#!/usr/bin/env node
/**
 * WebSocket shim for pi RPC mode.
 *
 * Bridges WebSocket clients ↔ pi --mode rpc stdin/stdout.
 *
 * Auth: pass ?secret=<SHIM_SECRET> in the WebSocket URL.
 *       If SHIM_SECRET env var is unset, auth is skipped (dev mode).
 *
 * Protocol:
 *   - Client → server: JSON lines (pi RPC commands)
 *   - Server → client: JSON lines (pi RPC events/responses)
 *
 * Usage:
 *   SHIM_SECRET=mysecret node shim.js
 *   node shim.js   # no auth
 */

"use strict";

const { spawn } = require("child_process");
const { createServer } = require("http");
const { WebSocketServer } = require("ws");
const { StringDecoder } = require("string_decoder");
const { URL } = require("url");

const PORT = parseInt(process.env.SHIM_PORT || "8765", 10);
const SECRET = process.env.SHIM_SECRET || "";
const PI_BIN = process.env.PI_BIN || "pi";
const PI_EXTRA_ARGS = process.env.PI_EXTRA_ARGS ? process.env.PI_EXTRA_ARGS.split(" ") : [];

// ── JSONL reader ─────────────────────────────────────────────────────────────
// Compliant with pi RPC framing spec: split on \n only, strip trailing \r.
function attachJsonlReader(stream, onLine) {
  const decoder = new StringDecoder("utf8");
  let buffer = "";

  stream.on("data", (chunk) => {
    buffer += typeof chunk === "string" ? chunk : decoder.write(chunk);
    while (true) {
      const idx = buffer.indexOf("\n");
      if (idx === -1) break;
      let line = buffer.slice(0, idx);
      buffer = buffer.slice(idx + 1);
      if (line.endsWith("\r")) line = line.slice(0, -1);
      if (line.trim()) onLine(line);
    }
  });

  stream.on("end", () => {
    buffer += decoder.end();
    if (buffer.trim()) onLine(buffer.endsWith("\r") ? buffer.slice(0, -1) : buffer);
  });
}

// ── HTTP + WS server ──────────────────────────────────────────────────────────
const httpServer = createServer((_req, res) => {
  res.writeHead(200, { "Content-Type": "text/plain" });
  res.end("pi WebSocket shim running\n");
});

const wss = new WebSocketServer({ noServer: true });

httpServer.on("upgrade", (req, socket, head) => {
  // Auth check
  if (SECRET) {
    let reqUrl;
    try {
      reqUrl = new URL(req.url, `http://localhost:${PORT}`);
    } catch {
      socket.destroy();
      return;
    }
    if (reqUrl.searchParams.get("secret") !== SECRET) {
      socket.write("HTTP/1.1 401 Unauthorized\r\n\r\n");
      socket.destroy();
      console.error("[shim] Rejected connection: bad or missing secret");
      return;
    }
  }
  wss.handleUpgrade(req, socket, head, (ws) => wss.emit("connection", ws, req));
});

wss.on("connection", (ws, req) => {
  const clientId = Date.now().toString(36);
  console.log(`[shim] Client connected: ${clientId}`);

  // ── Spawn pi ──────────────────────────────────────────────────────────────
  const piArgs = ["--mode", "rpc", "--no-session", ...PI_EXTRA_ARGS];
  console.log(`[shim] Spawning: ${PI_BIN} ${piArgs.join(" ")}`);
  const pi = spawn(PI_BIN, piArgs, {
    stdio: ["pipe", "pipe", "pipe"],
    env: { ...process.env },
  });

  let piAlive = true;

  // pi stdout → WS
  attachJsonlReader(pi.stdout, (line) => {
    if (ws.readyState === ws.OPEN) {
      ws.send(line);
    }
  });

  // pi stderr → local console (not forwarded to client to keep protocol clean)
  pi.stderr.on("data", (d) => {
    process.stderr.write(`[pi stderr] ${d}`);
  });

  pi.on("exit", (code, signal) => {
    piAlive = false;
    console.log(`[shim] pi exited: code=${code} signal=${signal}`);
    if (ws.readyState === ws.OPEN) {
      ws.send(JSON.stringify({ type: "shim_event", event: "pi_exit", code, signal }));
      ws.close();
    }
  });

  // WS → pi stdin
  ws.on("message", (data) => {
    if (!piAlive) {
      ws.send(JSON.stringify({ type: "shim_error", error: "pi process has exited" }));
      return;
    }
    const text = typeof data === "string" ? data : data.toString("utf8");
    // Forward each line (clients may batch multiple commands)
    for (const line of text.split("\n")) {
      const trimmed = line.replace(/\r$/, "").trim();
      if (trimmed) {
        pi.stdin.write(trimmed + "\n");
      }
    }
  });

  ws.on("close", () => {
    console.log(`[shim] Client disconnected: ${clientId}`);
    if (piAlive) {
      pi.stdin.end();
      setTimeout(() => {
        if (piAlive) pi.kill("SIGTERM");
      }, 3000);
    }
  });

  ws.on("error", (err) => {
    console.error(`[shim] WS error (${clientId}):`, err.message);
  });
});

httpServer.listen(PORT, () => {
  console.log(`[shim] Listening on ws://0.0.0.0:${PORT}`);
  if (SECRET) {
    console.log(`[shim] Auth: ?secret=<SHIM_SECRET> required`);
  } else {
    console.log(`[shim] Auth: DISABLED (set SHIM_SECRET to enable)`);
  }
});

process.on("SIGTERM", () => {
  console.log("[shim] SIGTERM received, shutting down");
  wss.close();
  httpServer.close();
  process.exit(0);
});
