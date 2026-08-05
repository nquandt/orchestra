import {
  encodeFrame,
  isNotification,
  isRequest,
  isResponse,
  NdjsonDecoder,
  RPC_ERRORS,
  type JsonRpcError,
  type JsonRpcId,
  type JsonRpcMessage,
  type JsonRpcNotification,
  type JsonRpcRequest,
} from "@orchestra/agent";

export class AcpRpcError extends Error {
  readonly code: number;
  readonly data?: unknown;
  constructor(error: JsonRpcError) {
    super(error.message);
    this.name = "AcpRpcError";
    this.code = error.code;
    this.data = error.data;
  }
}

export interface AcpConnectionOptions {
  /** Writes one already-framed message to the agent. */
  send: (frame: string) => void | Promise<void>;
  /** Agent → client notifications (`session/update`). */
  onNotification: (notification: JsonRpcNotification) => void;
  /**
   * Agent → client *requests* (`session/request_permission`, `fs/read_text_file`, …).
   * Not implemented in this phase — our agent is gated at tool construction, which is
   * stronger. Unhandled requests are answered with methodNotFound rather than ignored:
   * an agent blocked forever on a reply we never send is the worst of both.
   */
  onRequest?: (request: JsonRpcRequest) => Promise<unknown>;
  log?: (message: string) => void;
}

/**
 * JSON-RPC 2.0 request/response correlation over an NDJSON byte stream.
 *
 * Deliberately transport-free: it is handed `send` and fed bytes via `receive`, so the
 * same object drives a real subprocess in production and an in-memory pipe in tests
 * without a mock of the protocol itself.
 */
export class AcpConnection {
  private readonly opts: AcpConnectionOptions;
  private readonly decoder = new NdjsonDecoder();
  private readonly pending = new Map<
    JsonRpcId,
    { resolve: (value: unknown) => void; reject: (err: Error) => void; method: string }
  >();
  private nextId = 1;
  private closedReason: string | null = null;

  constructor(options: AcpConnectionOptions) {
    this.opts = options;
  }

  private log(message: string): void {
    this.opts.log?.(message);
  }

  async request<T = unknown>(method: string, params?: unknown): Promise<T> {
    if (this.closedReason) throw new Error(`ACP connection closed: ${this.closedReason}`);
    const id = this.nextId++;
    const promise = new Promise<unknown>((resolve, reject) => {
      this.pending.set(id, { resolve, reject, method });
    });
    await this.opts.send(encodeFrame({ jsonrpc: "2.0", id, method, params }));
    return (await promise) as T;
  }

  async notify(method: string, params?: unknown): Promise<void> {
    if (this.closedReason) return;
    await this.opts.send(encodeFrame({ jsonrpc: "2.0", method, params }));
  }

  /** Feed bytes from the agent's stdout. Chunk boundaries are arbitrary. */
  receive(chunk: string): void {
    for (const result of this.decoder.push(chunk)) {
      if (!result.ok) {
        this.log(`dropping malformed frame: ${result.error} (${result.line.slice(0, 200)})`);
        continue;
      }
      void this.dispatch(result.message);
    }
  }

  /** Handle a trailing frame written without its newline before the process exited. */
  flush(): void {
    for (const result of this.decoder.flush()) {
      if (result.ok) void this.dispatch(result.message);
    }
  }

  private async dispatch(msg: JsonRpcMessage): Promise<void> {
    if (isResponse(msg)) {
      const id = msg.id;
      if (id === null) return;
      const entry = this.pending.get(id);
      if (!entry) {
        this.log(`response for unknown request id ${String(id)}`);
        return;
      }
      this.pending.delete(id);
      if (msg.error) entry.reject(new AcpRpcError(msg.error));
      else entry.resolve(msg.result);
      return;
    }

    if (isRequest(msg)) {
      if (!this.opts.onRequest) {
        await this.opts.send(
          encodeFrame({
            jsonrpc: "2.0",
            id: msg.id,
            error: {
              code: RPC_ERRORS.methodNotFound,
              message: `client does not implement "${msg.method}"`,
            },
          }),
        );
        return;
      }
      try {
        const result = await this.opts.onRequest(msg);
        await this.opts.send(encodeFrame({ jsonrpc: "2.0", id: msg.id, result }));
      } catch (err) {
        await this.opts.send(
          encodeFrame({
            jsonrpc: "2.0",
            id: msg.id,
            error: { code: RPC_ERRORS.internalError, message: (err as Error).message },
          }),
        );
      }
      return;
    }

    if (isNotification(msg)) this.opts.onNotification(msg);
  }

  /**
   * Fail every in-flight request. Called when the subprocess exits: without it a turn
   * whose agent died just hangs until the harness prompt timeout, and the transcript
   * shows nothing at all rather than the exit that actually happened.
   */
  close(reason: string): void {
    this.closedReason = reason;
    for (const [id, entry] of this.pending) {
      entry.reject(new Error(`${entry.method} failed: ${reason}`));
      this.pending.delete(id);
    }
  }

  get isClosed(): boolean {
    return this.closedReason !== null;
  }
}
