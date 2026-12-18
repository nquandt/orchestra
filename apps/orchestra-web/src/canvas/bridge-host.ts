/**
 * The host side of the canvas bridge: it checks each message of a frame and answers it. No DOM and no React here (the
 * tests drive it with fakes); canvas-frame.tsx wires it to the iframe.
 *
 * - A message counts only when it comes from the frame's own window, with the opaque origin "null" (`acceptsEvent`).
 * - A query must be one of the known read-only queries, listed in the canvas's `needs`, with strict parameters. The
 *   host runs it with the rights of the person who looks at the page (the `query` handler uses their API client); a
 *   canvas cannot name another project.
 * - The calls are `askLead`, `navigate`, `createWorkItem` and `state.save`. Each other name is refused. `askLead` and
 *   `createWorkItem` only open a dialog; nothing is written until the person confirms it.
 * - Limits: 16 KiB a message, 60 messages a second (the third time over, the frame stops), 24 queries at once.
 * - The watchdog: a ping every 2 seconds while the page is visible; when the frame answers no ping for 10 seconds
 *   after the first unanswered one, the frame stops ("This canvas stopped"). A frame that loops or runs out of memory
 *   stops answering. A pause of the page itself (sleep, a hidden tab's slow timers) starts the watchdog again.
 */
import {
  CANVAS_QUERY_NAMES,
  CANVAS_QUERY_PARAMS,
  CanvasAskLeadArgs as AskLeadArgs,
  CanvasCreateWorkItemArgs as CreateWorkItemArgs,
  CanvasNavigateTarget as NavigateTargetSchema,
  CanvasSaveStateArgs as SaveStateArgs,
  type CanvasNavigateTarget,
  type CanvasQueryName,
} from "@orchestra/orchestra-contract/canvas.ts";
import {
  BRIDGE_CALLS,
  CANVAS_CHANNEL,
  FRAME_MAX_SUBSCRIPTIONS,
  FRAME_MESSAGE_MAX_BYTES,
  FRAME_MESSAGES_PER_SECOND,
  HOST_PAUSE_MS,
  PING_EVERY_MS,
  STALL_AFTER_MS,
  type HostMessage,
} from "./protocol.ts";

export type NavigateTarget = CanvasNavigateTarget;
/** A host message as it is posted: with the channel. */
export type HostEnvelope = HostMessage & { channel: string };

export type QueryResult = { ok: true; data: unknown } | { ok: false; error: string };

export interface BridgeHandlers {
  /** Watch a query; `push` gets each new result. Gives the function that stops the watch. */
  query(name: CanvasQueryName, params: Record<string, unknown>, push: (result: QueryResult) => void): () => void;
  askLead(prompt: string, options: { panel?: boolean }): Promise<unknown>;
  navigate(target: NavigateTarget): Promise<unknown>;
  createWorkItem(fields: { title?: string; description?: string }): Promise<unknown>;
  saveState(key: string, value: unknown): Promise<unknown>;
  /** The frame is ready: the host sends `init`. */
  ready(): void;
  height(px: number): void;
  /** An error of the canvas (its script, its markup, a refused call), for the code view. */
  error(message: string): void;
  /** The frame was stopped; the page shows "This canvas stopped" and the reason. */
  stopped(reason: string): void;
}

/** Only the frame's own window, with the opaque origin of a sandbox without allow-same-origin. */
export function acceptsEvent(event: { source: unknown; origin: string }, frameWindow: unknown): boolean {
  return frameWindow !== null && frameWindow !== undefined && event.source === frameWindow && event.origin === "null";
}

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));
const issues = (error: { issues: readonly { path: readonly PropertyKey[]; message: string }[] }) => error.issues.map((issue) => (issue.path.length ? `${issue.path.map(String).join(".")}: ${issue.message}` : issue.message)).join("; ");

export class CanvasBridgeHost {
  private readonly watches = new Map<number, () => void>();
  private windowStart: number;
  private windowCount = 0;
  private strikes = 0;
  /** When the first ping that has no answer yet was sent; null when the frame answered each ping. */
  private waitingSince: number | null = null;
  private lastTick: number;
  private lastPing = Number.NEGATIVE_INFINITY;
  private pingNumber = 0;
  private answered = 0;
  private stoppedReason: string | null = null;

  constructor(
    private readonly needs: readonly string[],
    private readonly post: (message: HostEnvelope) => void,
    private readonly handlers: BridgeHandlers,
    private readonly now: () => number,
  ) {
    this.windowStart = now();
    this.lastTick = now();
  }

  get stopped(): string | null {
    return this.stoppedReason;
  }

  private send(message: HostMessage): void {
    if (this.stoppedReason === null) this.post({ channel: CANVAS_CHANNEL, ...message });
  }

  /** A message of the frame (after `acceptsEvent`). */
  receive(data: unknown): void {
    if (this.stoppedReason !== null) return;
    const at = this.now();
    if (at - this.windowStart >= 1000) {
      this.windowStart = at;
      this.windowCount = 0;
    }
    this.windowCount++;
    if (this.windowCount === FRAME_MESSAGES_PER_SECOND + 1) {
      this.strikes++;
      if (this.strikes >= 3) return this.stop("it sent too many messages");
      this.handlers.error(`the canvas sent more than ${FRAME_MESSAGES_PER_SECOND} messages in a second; the rest were dropped`);
    }
    if (this.windowCount > FRAME_MESSAGES_PER_SECOND) return;

    let size: number;
    try {
      size = JSON.stringify(data)?.length ?? 0;
    } catch {
      return this.handlers.error("a message of the canvas is not JSON");
    }
    if (size > FRAME_MESSAGE_MAX_BYTES) return this.handlers.error(`a message of the canvas has more than ${FRAME_MESSAGE_MAX_BYTES} bytes`);
    if (!data || typeof data !== "object") return;
    const message = data as Record<string, unknown>;
    if (message.channel !== CANVAS_CHANNEL) return;

    switch (message.t) {
      case "ready": this.waitingSince = null; this.handlers.ready(); return;
      case "pong": {
        // The frame answers in order: a pong of any ping sent since the last answer shows that it runs now.
        const n = message.n;
        if (typeof n === "number" && n > this.answered && n <= this.pingNumber) {
          this.answered = n;
          this.waitingSince = null;
        }
        return;
      }
      case "height": if (typeof message.px === "number" && Number.isFinite(message.px)) this.handlers.height(Math.max(0, Math.min(message.px, 20_000))); return;
      case "error": if (typeof message.message === "string") this.handlers.error(message.message.slice(0, 2000)); return;
      case "subscribe": return this.subscribe(message.sub, message.name, message.params);
      case "unsubscribe": {
        if (typeof message.sub !== "number") return;
        this.watches.get(message.sub)?.();
        this.watches.delete(message.sub);
        return;
      }
      case "call": return void this.call(message.id, message.method, message.args);
      default:
        this.handlers.error(`the canvas sent an unknown message`);
    }
  }

  private subscribe(sub: unknown, name: unknown, params: unknown): void {
    if (typeof sub !== "number" || !Number.isInteger(sub)) return;
    const refuse = (error: string) => {
      this.handlers.error(error);
      this.send({ t: "data", sub, ok: false, error });
    };
    if (typeof name !== "string" || !(CANVAS_QUERY_NAMES as readonly string[]).includes(name)) return refuse(`there is no query "${String(name)}"`);
    if (!this.needs.includes(name)) return refuse(`the canvas does not list "${name}" in needs`);
    if (this.watches.has(sub)) return refuse("the query id is in use");
    if (this.watches.size >= FRAME_MAX_SUBSCRIPTIONS) return refuse(`a canvas watches at most ${FRAME_MAX_SUBSCRIPTIONS} queries at once`);
    const parsed = CANVAS_QUERY_PARAMS[name as CanvasQueryName].safeParse(params ?? {});
    if (!parsed.success) return refuse(`the parameters of ${name}: ${issues(parsed.error)}`);
    // Registered before the handler runs: a cached result is pushed at once, during the call.
    this.watches.set(sub, () => {});
    const stop = this.handlers.query(name as CanvasQueryName, parsed.data as Record<string, unknown>, (result) => {
      if (!this.watches.has(sub)) return;
      this.send(result.ok ? { t: "data", sub, ok: true, data: result.data, loading: false } : { t: "data", sub, ok: false, error: result.error });
    });
    this.watches.set(sub, stop);
  }

  private async call(id: unknown, method: unknown, args: unknown): Promise<void> {
    if (typeof id !== "number" || !Number.isInteger(id)) return;
    const answer = (result: { ok: true; value: unknown } | { ok: false; error: string }) => this.send({ t: "result", id, ...result } as HostMessage);
    if (typeof method !== "string" || !(BRIDGE_CALLS as readonly string[]).includes(method)) {
      const error = `"${String(method)}" is not a call of the canvas bridge; a canvas reads with queries and writes only through a dialog`;
      this.handlers.error(error);
      return answer({ ok: false, error });
    }
    const list = Array.isArray(args) ? args : [];
    try {
      switch (method) {
        case "askLead": {
          const parsed = AskLeadArgs.safeParse(list);
          if (!parsed.success) throw new Error(`askLead: ${issues(parsed.error)}`);
          return answer({ ok: true, value: await this.handlers.askLead(parsed.data[0], parsed.data[1] ?? {}) });
        }
        case "navigate": {
          const parsed = NavigateTargetSchema.safeParse(list[0]);
          if (!parsed.success) throw new Error("navigate: the target is a page name, { workItem }, { thread } or { page }");
          return answer({ ok: true, value: await this.handlers.navigate(parsed.data) });
        }
        case "createWorkItem": {
          const parsed = CreateWorkItemArgs.safeParse(list.length ? list : [{}]);
          if (!parsed.success) throw new Error(`createWorkItem: ${issues(parsed.error)}`);
          return answer({ ok: true, value: await this.handlers.createWorkItem(parsed.data[0]) });
        }
        case "state.save": {
          const parsed = SaveStateArgs.safeParse(list);
          if (!parsed.success) throw new Error(`state.save: ${issues(parsed.error)}`);
          return answer({ ok: true, value: await this.handlers.saveState(parsed.data[0], parsed.data[1]) });
        }
      }
    } catch (error) {
      this.handlers.error(errorText(error));
      return answer({ ok: false, error: errorText(error) });
    }
  }

  /** The watchdog: call it often (every second). While the page is hidden, the frame does not have to answer. */
  tick(visible: boolean): void {
    if (this.stoppedReason !== null) return;
    const at = this.now();
    const paused = at - this.lastTick > HOST_PAUSE_MS;
    this.lastTick = at;
    if (!visible || paused) {
      // Hidden: the frame does not have to answer. Paused: the frame had no ping to answer. Start again.
      this.waitingSince = null;
      this.lastPing = Number.NEGATIVE_INFINITY;
      if (!visible) return;
    }
    if (this.waitingSince !== null && at - this.waitingSince > STALL_AFTER_MS) return this.stop("it did not answer for 10 seconds (it may use too much CPU or memory)");
    if (at - this.lastPing >= PING_EVERY_MS) {
      this.lastPing = at;
      this.pingNumber++;
      this.waitingSince ??= at;
      this.send({ t: "ping", n: this.pingNumber });
    }
  }

  /** Send the first state to the frame. */
  init(message: Omit<Extract<HostMessage, { t: "init" }>, "t">): void {
    this.send({ t: "init", ...message });
  }

  stop(reason: string): void {
    if (this.stoppedReason !== null) return;
    this.dispose();
    this.stoppedReason = reason;
    this.handlers.stopped(reason);
  }

  dispose(): void {
    for (const stop of this.watches.values()) stop();
    this.watches.clear();
  }
}
