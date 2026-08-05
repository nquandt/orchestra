/**
 * JSON-RPC 2.0 over NDJSON: one JSON object per line, `\n`-terminated.
 *
 * The one thing this file exists to get right: **a chunk is not a message.** Pipes
 * split writes at buffer boundaries, so a decoder that assumes one read equals one
 * frame works perfectly in tests and fails on the first long tool result — which is
 * both the most common real payload and the hardest failure to attribute, because it
 * presents as a protocol error rather than as a buffering bug. `NdjsonDecoder` keeps a
 * remainder across pushes and emits only whole lines.
 */

export type JsonRpcId = number | string;

export interface JsonRpcRequest {
  jsonrpc: "2.0";
  id: JsonRpcId;
  method: string;
  params?: unknown;
}

export interface JsonRpcNotification {
  jsonrpc: "2.0";
  method: string;
  params?: unknown;
}

export interface JsonRpcError {
  code: number;
  message: string;
  data?: unknown;
}

export interface JsonRpcResponse {
  jsonrpc: "2.0";
  id: JsonRpcId | null;
  result?: unknown;
  error?: JsonRpcError;
}

export type JsonRpcMessage = JsonRpcRequest | JsonRpcNotification | JsonRpcResponse;

/** Standard JSON-RPC codes, plus the two ACP needs. */
export const RPC_ERRORS = {
  parseError: -32700,
  invalidRequest: -32600,
  methodNotFound: -32601,
  invalidParams: -32602,
  internalError: -32603,
} as const;

export function isRequest(msg: JsonRpcMessage): msg is JsonRpcRequest {
  return "method" in msg && "id" in msg && (msg as JsonRpcRequest).id !== undefined;
}

export function isNotification(msg: JsonRpcMessage): msg is JsonRpcNotification {
  return "method" in msg && !("id" in msg);
}

export function isResponse(msg: JsonRpcMessage): msg is JsonRpcResponse {
  return !("method" in msg) && "id" in msg;
}

/** Serialize one message as a single NDJSON frame. */
export function encodeFrame(msg: JsonRpcMessage): string {
  // JSON.stringify never emits a raw newline inside a string (it escapes them), so
  // one message is always exactly one line. That invariant is what makes `\n` a safe
  // frame delimiter, and it is why the encoder is this short.
  return `${JSON.stringify(msg)}\n`;
}

export interface DecodedFrame {
  ok: true;
  message: JsonRpcMessage;
}

export interface DecodeFailure {
  ok: false;
  /** The offending line, for a diagnostic that names what could not be parsed. */
  line: string;
  error: string;
}

export type DecodeResult = DecodedFrame | DecodeFailure;

/**
 * Accumulates bytes and yields whole frames.
 *
 * A malformed line is reported rather than thrown: one bad frame from a chatty agent
 * must not take down a session that is otherwise working, and the caller decides
 * whether to log it or fail the turn.
 */
export class NdjsonDecoder {
  private buffer = "";

  /** Feed a chunk of arbitrary size — including one that splits a frame mid-token. */
  push(chunk: string): DecodeResult[] {
    this.buffer += chunk;
    const results: DecodeResult[] = [];

    let newlineIndex = this.buffer.indexOf("\n");
    while (newlineIndex !== -1) {
      const line = this.buffer.slice(0, newlineIndex);
      this.buffer = this.buffer.slice(newlineIndex + 1);
      const trimmed = line.trim();
      // Blank lines are not an error: an agent that pretty-prints its own logs to
      // stderr and flushes stdout separately can legitimately emit one.
      if (trimmed) results.push(parseLine(trimmed));
      newlineIndex = this.buffer.indexOf("\n");
    }

    return results;
  }

  /**
   * Drain a trailing frame that arrived without its newline — which is what a process
   * writing its last message and exiting immediately produces.
   */
  flush(): DecodeResult[] {
    const trimmed = this.buffer.trim();
    this.buffer = "";
    return trimmed ? [parseLine(trimmed)] : [];
  }

  /** Bytes held back waiting for a terminator. Non-zero mid-stream is normal. */
  get pending(): number {
    return this.buffer.length;
  }
}

function parseLine(line: string): DecodeResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch (err) {
    return { ok: false, line, error: (err as Error).message };
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { ok: false, line, error: "frame is not a JSON object" };
  }
  const msg = parsed as Record<string, unknown>;
  if (msg.jsonrpc !== "2.0") {
    return { ok: false, line, error: `expected jsonrpc "2.0", got ${JSON.stringify(msg.jsonrpc)}` };
  }
  return { ok: true, message: parsed as JsonRpcMessage };
}
