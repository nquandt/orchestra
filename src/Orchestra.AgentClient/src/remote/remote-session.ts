/**
 * Remote session (spec/openspecs/remote-sessions.md): the agent loop runs on a
 * cloud sandbox; this client creates the session, streams its events over SSE
 * into the shared reducer, and relays follow-ups/cancel through the sessions API.
 * Sessions are not jobs — jobs are autonomous runs; this is a live developer
 * session with its own /api/sessions surface.
 *
 * Flow:
 * 1. POST /api/sessions { repoUrl, branch, prompt, … } → sessionId
 * 2. GET /api/sessions/{id}/events (SSE, ?since= resume) → HarnessEvent → reducer
 * 3. POST /api/sessions/{id}/follow-up on submitFollowUp()
 * 4. DELETE /api/sessions/{id} on abort() (ends the session; worker pushes + exits)
 *
 * Attach (spec/openspecs/session-attach.md): constructing with opts.jobId skips
 * creation — start() replays the persisted event log through the reducer
 * (rehydrating the full transcript), then resumes live SSE with ?since=<last
 * replayed event>. dispose() without abort() detaches: the session keeps
 * running on its sandbox.
 */

import type { AgentMode, HarnessEvent } from "@orchestra/harness";
import { createEmptyTranscript, reduceHarnessEvent } from "../event-reducer.js";
import type {
  AgentSessionClient,
  HarnessStatus,
  RemoteSessionOptions,
  TranscriptState,
} from "../transcript-types.js";

const AUTO_CONTINUE_REASONS = ["premature_stop", "incomplete_deliverable", "step_limit"] as const;

function parseAutoContinueReason(raw: unknown): (typeof AUTO_CONTINUE_REASONS)[number] {
  const s = String(raw ?? "");
  return (AUTO_CONTINUE_REASONS as readonly string[]).includes(s)
    ? (s as (typeof AUTO_CONTINUE_REASONS)[number])
    : "incomplete_deliverable";
}

export function createRemoteSession(opts: RemoteSessionOptions): RemoteSession {
  return new RemoteSession(opts);
}

/** Map a persisted job event (worker.* wrappers included) to a reducible HarnessEvent. */
export function mapJobEventToHarnessEvent(evt: Record<string, unknown>): HarnessEvent | null {
  const type = String(evt.type ?? "");
  switch (type) {
    case "worker.started":
      return {
        type: "harness.started",
        model: String(evt.model ?? ""),
        promptLength: Number(evt.promptLength ?? 0),
        timestamp: Date.now(),
      };
    case "worker.error":
      return { type: "harness.error", error: String(evt.error ?? "unknown"), timestamp: Date.now() };
    case "worker.rate_limited":
      return {
        type: "harness.rate_limited",
        attempt: Number(evt.attempt ?? 0),
        delayMs: Number(evt.delayMs ?? 0),
        error: String(evt.error ?? ""),
        timestamp: Date.now(),
      };
    case "worker.auto_continue":
      return {
        type: "harness.auto_continue",
        attempt: Number(evt.attempt ?? 0),
        reason: parseAutoContinueReason(evt.reason),
        stats: (evt.stats ?? {}) as never,
        timestamp: Date.now(),
      };
    case "worker.prompt_timeout":
      return {
        type: "harness.prompt_timeout",
        label: String(evt.label ?? ""),
        timeoutMs: Number(evt.timeoutMs ?? 0),
        timestamp: Date.now(),
      };
    // Harness/agent events are persisted with their native shape — pass through.
    case "turn_start":
    case "turn_end":
    case "message_update":
    case "message_end":
    case "tool_execution_start":
    case "tool_execution_update":
    case "tool_execution_end":
    case "agent_end":
    case "user.message":
    case "context_compose":
    case "context_compress_start":
    case "context_compress_end":
    case "context_retry":
    case "harness.model_changed":
    case "harness.resumed":
    case "harness.follow_up":
    // Added with agent modes. A type missing from this list is dropped HERE, at the
    // client — it still persists to SQL, still survives replay, and simply never renders,
    // which no test of the emitting side can catch. `remote-session.pass-through.test.ts`
    // asserts every HarnessEvent type reaches this list for exactly that reason.
    case "harness.plan":
    case "harness.mode_changed":
    case "harness.context_reset":
      return evt as unknown as HarnessEvent;
    default:
      return null;
  }
}

/** Human-readable side-channel lines for job lifecycle events the reducer doesn't know. */
export function describeJobLifecycleEvent(evt: Record<string, unknown>): string | null {
  const type = String(evt.type ?? "");
  switch (type) {
    case "job.created":
      return "Remote session created — provisioning sandbox…";
    case "sandbox.provisioning":
      return "Provisioning sandbox…";
    case "sandbox.ready":
      return "Sandbox ready";
    case "git.branch-pushed":
      return `Pushed ${evt.branch} @ ${String(evt.commitSha ?? "").slice(0, 7)} (${evt.reason ?? "turn"})`;
    case "git.push-failed":
      return `Push failed: ${evt.error}`;
    case "session.remote-sync":
      return `Synced remote commits on ${evt.branch} (${evt.outcome})`;
    case "session.repo-added":
      return `Repo added to session: ${evt.repo} (${evt.dir})`;
    case "session.repo-add-failed":
      return `Failed to add repo ${evt.repo}`;
    case "pr.created":
      return `Pull request created: ${evt.url}`;
    case "job.handoff":
      return typeof evt.summary === "string" && evt.summary ? `Handoff: ${evt.summary}` : null;
    default:
      return null;
  }
}

interface SseEvent {
  data: string;
  id?: string;
}

/** Persisted event-log entry (GET /api/sessions/{id}/event-log). */
export interface SessionEventLogEntry {
  id: string;
  eventType: string;
  data: string;
}

/**
 * Merge a persisted event-log entry into the same shape the SSE stream emits:
 * the JSON payload with `type` injected from eventType when the payload lacks it
 * (mirrors StreamJobEventsAsync server-side).
 */
export function parseEventLogEntry(entry: SessionEventLogEntry): Record<string, unknown> | null {
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(entry.data || "{}") as Record<string, unknown>;
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null) return null;
  if (!parsed.type) parsed.type = entry.eventType;
  return parsed;
}

/** Incremental SSE frame parser (frames are `data: …` / `id: …` lines ending in a blank line). */
export function parseSseChunk(buffer: string): { events: SseEvent[]; rest: string } {
  const events: SseEvent[] = [];
  const frames = buffer.split("\n\n");
  const rest = frames.pop() ?? "";
  for (const frame of frames) {
    let data = "";
    let id: string | undefined;
    for (const line of frame.split("\n")) {
      if (line.startsWith("data:")) data += line.slice(5).trim();
      else if (line.startsWith("id:")) id = line.slice(3).trim();
    }
    if (data) events.push({ data, id });
  }
  return { events, rest };
}

/**
 * Where the remote session is in its startup handshake — drives the TUI's
 * connecting indicator.
 *
 * unstarted → creating (POST /api/sessions in flight; slow when the API cold-starts)
 * → provisioning (session accepted, sandbox spinning up) → connected (worker
 * emitted its first event) → ended (stream_end / abort / dispose).
 */
export type RemoteConnectionPhase = "unstarted" | "creating" | "provisioning" | "connected" | "ended";

export class RemoteSession implements AgentSessionClient {
  readonly mode = "remote" as const;

  private readonly opts: RemoteSessionOptions;
  private readonly fetchImpl: typeof fetch;
  private readonly subscribers = new Set<(event: HarnessEvent) => void>();
  private transcript: TranscriptState = createEmptyTranscript();
  private jobIdValue: string | null = null;
  private lastEventId: string | null = null;
  private disposed = false;
  private terminal = false;
  private streamAbort: AbortController | null = null;
  private streamLoop: Promise<void> | null = null;
  private logCounter = 0;
  private phase: RemoteConnectionPhase = "unstarted";
  private pendingFollowUps: string[] = [];
  private streamRetryLogged = false;
  /** Turns whose assistant message already finalized — late deltas for them are dropped. */
  private readonly completedTurns = new Set<number>();
  /** Serializes follow-up POSTs so messages reach the worker in the order the user sent them. */
  private sendChain: Promise<unknown> = Promise.resolve();
  /** User messages shown optimistically, awaiting the worker's echo (which we then dedupe). */
  private readonly optimisticEchoes: string[] = [];

  constructor(opts: RemoteSessionOptions) {
    this.opts = opts;
    // Bind to globalThis: the browser's fetch throws "Illegal invocation" when
    // called as a method (this.fetchImpl(...)) rather than on window.
    this.fetchImpl = opts.fetchImpl ?? fetch.bind(globalThis);
    this.jobIdValue = opts.jobId ?? null;
  }

  get status(): HarnessStatus {
    return this.transcript.status;
  }

  get jobId(): string | null {
    return this.jobIdValue;
  }

  get connectionPhase(): RemoteConnectionPhase {
    return this.phase;
  }

  private debug(line: string): void {
    try {
      this.opts.onDebug?.(`${new Date().toISOString()} ${line}`);
    } catch {
      /* diagnostics must never break the session */
    }
  }

  /** Create the job and begin streaming. Provisions the sandbox immediately so the
   *  TUI can show a connecting state; an empty prompt starts the worker in
   *  interactive wait-for-follow-up mode (see agent-harness skipInitialTurn). */
  async start(): Promise<void> {
    this.debug(
      `start() apiUrl=${this.opts.apiUrl} repo=${this.opts.repoUrl ?? "(none)"} branch=${this.opts.branch ?? "(none)"} ` +
        `promptLen=${this.opts.prompt?.trim().length ?? 0} jobId=${this.jobIdValue ?? "(new)"}`,
    );
    if (this.jobIdValue) {
      await this.attachExisting(this.jobIdValue);
      return;
    }
    await this.createJob(this.opts.prompt?.trim() ?? "");
  }

  /**
   * Attach to an existing session: replay the persisted event log through the
   * reducer so the full transcript appears, then resume live SSE from the last
   * replayed event id.
   */
  private async attachExisting(sessionId: string): Promise<void> {
    this.setPhase("provisioning");
    const info = (await this.api("GET", `/api/sessions/${sessionId}`)) as {
      status?: string;
      branch?: string;
    } | null;

    const entries = (await this.api("GET", `/api/sessions/${sessionId}/event-log`)) as
      | SessionEventLogEntry[]
      | null;
    let replayed = 0;
    for (const entry of entries ?? []) {
      const parsed = parseEventLogEntry(entry);
      if (parsed && this.applyEventRecord(parsed, { rehydrating: true })) replayed++;
      if (entry.id) this.lastEventId = entry.id;
    }
    this.debug(
      `attach ${sessionId} status=${info?.status ?? "?"} events=${entries?.length ?? 0} replayed=${replayed} lastEventId=${this.lastEventId ?? "(none)"}`,
    );

    const status = info?.status ?? "";
    if (status === "Completed" || status === "Failed" || status === "Cancelled") {
      this.terminal = true;
      this.setPhase("ended");
      this.dispatch({
        type: "harness.stopped",
        reason: status,
        success: status === "Completed",
        timestamp: Date.now(),
      });
      return;
    }

    this.pushLog(`Attached to session ${sessionId}${info?.branch ? ` on ${info.branch}` : ""} — transcript rehydrated (${replayed} events)`);
    // Keep whatever the replay established. "The session is alive" and "a turn is in flight" are
    // different things, and only the second should block steering: consumers map transcript.status
    // === "running" onto an in-flight turn and disable the composer on it. Overwriting the replayed
    // status here made every attach look mid-turn, so re-opening a Paused or WaitingHuman session —
    // exactly when a reply is wanted — left Send permanently disabled with no way to recover.
    //
    // With no events to replay there is no turn state to preserve, and the sandbox is starting the
    // first turn, so "running" is right.
    if (replayed === 0) {
      this.transcript = { ...this.transcript, status: "running" };
    }
    this.setPhase("connected");
    this.startStreaming();
  }

  subscribe(handler: (event: HarnessEvent) => void): () => void {
    this.subscribers.add(handler);
    return () => this.subscribers.delete(handler);
  }

  getTranscript(): TranscriptState {
    return this.transcript;
  }

  async submitFollowUp(text: string): Promise<void> {
    const trimmed = text.trim();
    if (!trimmed) return;

    // Echo immediately, in send order, so the message appears the instant the
    // user hits send and later worker echoes can't reorder the transcript.
    this.echoUserMessage(trimmed);

    if (!this.jobIdValue) {
      if (this.phase === "creating") {
        this.pendingFollowUps.push(trimmed);
        return;
      }
      throw new Error("Remote sandbox is not connected yet — wait for the connecting spinner to finish");
    }
    if (this.phase !== "connected" && this.phase !== "ended") {
      this.pendingFollowUps.push(trimmed);
      return;
    }
    await this.enqueueSend(trimmed);
  }

  /**
   * Switch the sandbox agent's mode.
   *
   * Nothing is echoed optimistically. The mode the client shows comes from the
   * `harness.mode_changed` event the worker emits once it has actually applied the
   * switch — rendering it before that would claim a restriction is in force while the
   * agent still holds every tool.
   */
  async setMode(mode: AgentMode): Promise<void> {
    if (!this.jobIdValue) throw new Error("Remote sandbox is not connected yet");
    await this.api("POST", `/api/sessions/${this.jobIdValue}/mode`, { mode });
  }

  /** Optimistically render a user message and mark it for echo-dedup. */
  private echoUserMessage(text: string): void {
    this.optimisticEchoes.push(text);
    this.dispatch({ type: "user.message", content: text, origin: this.opts.origin, timestamp: Date.now() });
  }

  /**
   * Deliver a follow-up, serialized behind any in-flight sends so the worker
   * receives them in order (Service Bus is best-effort FIFO with a single
   * consumer, so ordered client delivery keeps turns sequential).
   */
  private enqueueSend(text: string): Promise<void> {
    const send = this.sendChain.then(async () => {
      if (!this.jobIdValue) return;
      try {
        await this.api("POST", `/api/sessions/${this.jobIdValue}/follow-up`, { text, origin: this.opts.origin });
      } catch (err) {
        this.pushLog(`Failed to send message: ${(err as Error).message ?? String(err)}`);
      }
    });
    this.sendChain = send;
    return send;
  }

  /** End the remote session: the worker gets a cancel, pushes, and exits. */
  async abort(): Promise<void> {
    if (!this.jobIdValue || this.terminal) return;
    this.setPhase("ended");
    try {
      await this.api("DELETE", `/api/sessions/${this.jobIdValue}`);
    } catch {
      /* best-effort — session may already be terminal */
    }
  }

  /** Create the pull request for the session branch (the /pr slash command). */
  async createPullRequest(title?: string): Promise<{ url?: string }> {
    if (!this.jobIdValue) throw new Error("No remote session yet — send a message first");
    const res = await this.api("POST", `/api/sessions/${this.jobIdValue}/pr`, {
      title: title || null,
      description: null,
    });
    return (res ?? {}) as { url?: string };
  }

  dispose(): void {
    this.disposed = true;
    this.phase = "ended";
    this.streamAbort?.abort();
    this.subscribers.clear();
  }

  private async createJob(prompt: string): Promise<void> {
    if (!this.opts.repoUrl) throw new Error("Remote session requires a repo URL (push your branch first)");
    if (!this.opts.branch) throw new Error("Remote session requires a feature branch");

    this.setPhase("creating");
    // Surface the prompt immediately when the user supplied one — the create
    // call can take a while when the API cold-starts from zero replicas.
    if (prompt.trim()) {
      this.dispatch({ type: "user.message", content: prompt, origin: this.opts.origin, timestamp: Date.now() });
    }

    let created: unknown;
    try {
      created = await this.api("POST", "/api/sessions", {
        repoUrl: this.opts.repoUrl,
        branch: this.opts.branch,
        prompt,
        model: this.opts.model ?? null,
        projectId: this.opts.projectId ?? null,
        credentialName: this.opts.credentialName ?? null,
        title: this.opts.title ?? `Remote session on ${this.opts.branch}`,
      });
    } catch (err) {
      this.setPhase("unstarted"); // allow retry with the next message
      throw err;
    }
    const sessionId = (created as { id?: string })?.id
      ?? (created as { session?: { id?: string } })?.session?.id;
    if (!sessionId) {
      this.setPhase("unstarted");
      throw new Error("Session creation returned no id");
    }
    this.jobIdValue = sessionId;

    this.setPhase("provisioning");
    this.pushLog(`Remote session ${sessionId} on ${this.opts.branch} — provisioning sandbox…`);
    this.transcript = { ...this.transcript, status: "running" };

    this.startStreaming();

    // Relay anything queued while the session was still starting up, in order.
    const queued = this.pendingFollowUps.splice(0);
    for (const text of queued) await this.enqueueSend(text);
  }

  private setPhase(phase: RemoteConnectionPhase): void {
    if (this.phase === phase) return;
    this.debug(`phase ${this.phase} → ${phase}`);
    this.phase = phase;
    this.notify();
    if (phase === "connected") {
      void this.flushPendingFollowUps();
    }
  }

  private async flushPendingFollowUps(): Promise<void> {
    if (!this.jobIdValue) return;
    const queued = this.pendingFollowUps.splice(0);
    for (const text of queued) await this.enqueueSend(text);
  }

  /** Wake subscribers without a transcript-visible event (phase/log changes). */
  private notify(): void {
    const noop: HarnessEvent = { type: "harness.follow_up", textLength: 0, timestamp: Date.now() };
    for (const handler of this.subscribers) handler(noop);
    this.opts.onEvent?.(noop);
  }

  private startStreaming(): void {
    if (this.streamLoop || !this.jobIdValue) return;
    this.streamLoop = this.runStreamLoop().catch(() => undefined);
  }

  private async runStreamLoop(): Promise<void> {
    const jobId = this.jobIdValue!;
    while (!this.disposed && !this.terminal) {
      this.streamAbort = new AbortController();
      try {
        const headers: Record<string, string> = {
          Accept: "text/event-stream",
          ...(await this.resolveHeaders()),
        };
        const token = await this.resolveToken();
        if (token) headers.Authorization = `Bearer ${token}`;
        const since = this.lastEventId ? `?since=${encodeURIComponent(this.lastEventId)}` : "";
        this.debug(`SSE connect /api/sessions/${jobId}/events${since} token=${token ? `yes(${token.length})` : "NO"}`);
        const res = await this.fetchImpl(`${this.opts.apiUrl}/api/sessions/${jobId}/events${since}`, {
          headers,
          signal: this.streamAbort.signal,
        });
        this.debug(`SSE response status=${res.status} hasBody=${!!res.body}`);
        if (!res.ok || !res.body) throw new Error(`SSE connect failed (${res.status})`);

        this.streamRetryLogged = false;
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const { events, rest } = parseSseChunk(buffer);
          buffer = rest;
          for (const evt of events) this.handleSseEvent(evt);
          if (this.terminal) return;
        }
        this.debug("SSE stream ended (reader done)");
      } catch (err) {
        this.debug(`SSE error: ${(err as Error).message ?? String(err)} (disposed=${this.disposed} terminal=${this.terminal})`);
        if (this.disposed || this.terminal) return;
        if (!this.streamRetryLogged && this.phase === "provisioning") {
          this.streamRetryLogged = true;
          this.pushLog("Waiting for job event stream… (sandbox may still be starting)");
        }
      }
      if (!this.disposed && !this.terminal) {
        await new Promise((r) => setTimeout(r, 2000));
      }
    }
  }

  private handleSseEvent(evt: SseEvent): void {
    if (evt.id) this.lastEventId = evt.id;
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(evt.data) as Record<string, unknown>;
    } catch {
      return;
    }

    if (parsed.type === "stream_end") {
      this.terminal = true;
      this.setPhase("ended");
      this.dispatch({
        type: "harness.stopped",
        reason: String(parsed.jobStatus ?? "completed"),
        success: parsed.jobStatus === "Completed",
        timestamp: Date.now(),
      });
      return;
    }

    this.applyEventRecord(parsed, { rehydrating: false });
  }

  /**
   * Route one event payload (live SSE frame or replayed event-log entry) into
   * the transcript. Returns true when a harness event was dispatched.
   */
  private applyEventRecord(parsed: Record<string, unknown>, opts: { rehydrating: boolean }): boolean {
    // Before any mapping or dropping: consumers of out-of-band traffic on this
    // stream (the file explorer) need the records the reducer has no use for.
    // A throwing subscriber must not take the transcript down with it.
    try {
      this.opts.onRawEvent?.(parsed, { rehydrating: opts.rehydrating });
    } catch (err) {
      this.debug(`onRawEvent handler threw: ${err instanceof Error ? err.message : String(err)}`);
    }

    const harnessEvent = mapJobEventToHarnessEvent(parsed);
    if (harnessEvent) {
      // The worker echoes each follow-up as a user.message once it dequeues it
      // (possibly prefixed with a [[remote-sync]]/[[repo-added]] directive). We
      // already showed the user's message optimistically at send time, so drop
      // the echo to avoid a duplicate. Echoes from other clients (no matching
      // optimistic entry) and replayed history still render normally.
      if (harnessEvent.type === "user.message" && !opts.rehydrating) {
        const content = harnessEvent.content ?? "";
        const idx = this.optimisticEchoes.findIndex(
          (t) => content === t || content.trimEnd().endsWith(t),
        );
        if (idx >= 0) {
          this.optimisticEchoes.splice(idx, 1);
          this.completedTurns.clear(); // a new turn is beginning
          if (this.phase !== "ended") this.setPhase("connected");
          return false;
        }
      }
      // Service Bus → Processor → SQL doesn't guarantee strict ordering, so a
      // message_update chunk can be persisted after its message_end (in the SSE
      // stream *and* in the stored event log). The reducer would open a fresh
      // assistant bubble for the stray delta (an extra "Assistant:" fragment
      // mid-reply) — message_end already carried the full text, so late deltas
      // are dropped.
      if (harnessEvent.type === "message_end") {
        this.completedTurns.add(harnessEvent.turnId);
      } else if (
        harnessEvent.type === "tool_execution_start" ||
        harnessEvent.type === "turn_start" ||
        harnessEvent.type === "user.message"
      ) {
        // A new assistant message may legitimately follow these — stop dropping.
        this.completedTurns.clear();
      } else if (harnessEvent.type === "message_update" && this.completedTurns.has(harnessEvent.turnId)) {
        this.debug(`dropped late message_update for completed turn ${harnessEvent.turnId}`);
        return false;
      }
      // Any live harness-level event means the worker is up and streaming.
      // Replayed history says nothing about the worker's current state.
      if (!opts.rehydrating && this.phase !== "ended") this.setPhase("connected");
      this.dispatch(harnessEvent);
      return true;
    }

    const line = describeJobLifecycleEvent(parsed);
    // Skip provisioning noise when replaying history — only live progress matters.
    if (line && !opts.rehydrating) this.pushLog(line);
    return false;
  }

  private dispatch(event: HarnessEvent): void {
    this.transcript = reduceHarnessEvent(this.transcript, event);
    for (const handler of this.subscribers) handler(event);
    this.opts.onEvent?.(event);
  }

  private pushLog(content: string): void {
    this.transcript = {
      ...this.transcript,
      messages: [
        ...this.transcript.messages,
        {
          id: `remote-log-${this.logCounter++}`,
          role: "log" as const,
          content,
          timestamp: Date.now(),
        },
      ],
    };
    // Wake subscribers so UIs re-render; the log line is already in the transcript.
    this.notify();
  }

  private async resolveToken(): Promise<string | undefined> {
    const t = this.opts.token;
    if (typeof t === "function") return t();
    return t;
  }

  /**
   * Extra headers for a request. Applied BEFORE Authorization at both call sites, so a real bearer
   * token can never be displaced by one of these — the same precedence the API's scheme selector uses.
   */
  private async resolveHeaders(): Promise<Record<string, string>> {
    const h = this.opts.headers;
    if (!h) return {};
    return typeof h === "function" ? await h() : h;
  }

  private async api(method: string, path: string, body?: unknown): Promise<unknown> {
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      ...(await this.resolveHeaders()),
    };
    const token = await this.resolveToken();
    if (token) headers.Authorization = `Bearer ${token}`;
    this.debug(`API ${method} ${path} token=${token ? `yes(${token.length})` : "NO"}`);
    let res: Response;
    try {
      res = await this.fetchImpl(`${this.opts.apiUrl}${path}`, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    } catch (err) {
      this.debug(`API ${method} ${path} network error: ${(err as Error).message}`);
      throw new Error(`Cannot reach Orchestra API at ${this.opts.apiUrl}: ${(err as Error).message}`);
    }
    this.debug(`API ${method} ${path} → ${res.status}`);
    if (!res.ok) {
      let detail = "";
      try {
        detail = (await res.text()).slice(0, 300);
      } catch {}
      this.debug(`API ${method} ${path} error body: ${detail || "(empty)"}`);
      throw new Error(`API ${method} ${path} failed (${res.status})${detail ? `: ${detail}` : ""}`);
    }
    if (res.status === 204) return null;
    try {
      return await res.json();
    } catch {
      return null;
    }
  }
}
