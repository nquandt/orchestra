/** @jsxImportSource @opentui/react */
import { useEffect, useRef, useState, type RefObject } from "react";
import type { ScrollBoxRenderable } from "@opentui/core";
import { useKeyboard } from "@bunli/tui";
import { useRuntime } from "@bunli/runtime/app";
import { createLocalSession, createRemoteSession, formatContextUsage } from "@orchestra/agent-client";
import type { HarnessEvent } from "@orchestra/agent-client";
import type { TranscriptState } from "@orchestra/agent-client";

import { dispatchTuiCommand, isLocalSession, type TuiSession } from "./tui-commands.js";
import { isRemoteConnecting, isRemoteReady, printDetachHint, remoteConnectionLabel, remoteInputEnabled } from "./remote-ui.js";
import { isVagueFollowUp, ORCA_HOME, type RemoteConnectionPhase } from "@orchestra/agent-client";
import { createRingInputHistory, extractSeedHistoryFromTranscript } from "./input-history.js";
import { resolveToken } from "../lib/auth.ts";
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** Diagnostic trace for remote sessions — truncated at each session start. */
export const REMOTE_TUI_LOG_PATH = join(ORCA_HOME, "remote-tui.log");

function makeRemoteDebugLogger(header: string): (line: string) => void {
  try {
    mkdirSync(ORCA_HOME, { recursive: true });
    writeFileSync(REMOTE_TUI_LOG_PATH, `--- remote TUI ${new Date().toISOString()} ${header}\n`);
  } catch {
    return () => {};
  }
  return (line) => {
    try {
      appendFileSync(REMOTE_TUI_LOG_PATH, `${line}\n`);
    } catch {}
  };
}

const SPINNER_FRAMES = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];

const REMOTE_PHASE_TEXT: Record<RemoteConnectionPhase, string | null> = {
  unstarted: "Could not start remote session — fix the error below, then run /new to retry",
  creating: "Connecting to Orchestra — creating remote session (the API may be cold-starting, this can take up to a minute)…",
  provisioning: "Provisioning cloud sandbox — waiting for the agent to start (usually 1–2 minutes)…",
  connected: null,
  ended: "Remote session ended",
};

/** Set when the TUI runs against a cloud sandbox (`--remote` / `--attach`). */
export interface RemoteTuiConfig {
  apiUrl: string;
  /** Set when creating a new session (`--remote`). */
  repoUrl?: string;
  branch?: string;
  /** What branch preparation did (created/pushed/pulled), shown once at startup. */
  note?: string;
  /** Set when reconnecting to a running session (`--attach <id>`). */
  attachId?: string;
}

export interface AgentTuiProps {
  prompt?: string;
  cwd?: string;
  model?: string;
  autonomous?: boolean;
  scratchDir?: string;
  remote?: RemoteTuiConfig;
}

function scrollTranscriptBy(scrollRef: RefObject<ScrollBoxRenderable | null>, delta: number): void {
  const sb = scrollRef.current;
  if (!sb) return;
  sb.scrollBy({ x: 0, y: delta });
}

function scrollTranscriptToBottom(scrollRef: RefObject<ScrollBoxRenderable | null>): void {
  const sb = scrollRef.current;
  if (!sb) return;
  sb.scrollTop = Math.max(0, sb.scrollHeight - 1);
}

export function AgentTuiApp({ prompt, cwd, model, autonomous, scratchDir, remote }: AgentTuiProps) {
  const runtime = useRuntime();
  const sessionRef = useRef<TuiSession | null>(null);
  const scrollRef = useRef<ScrollBoxRenderable | null>(null);
  const [transcript, setTranscript] = useState<TranscriptState>({
    messages: [],
    status: "idle",
    currentTurnId: 0,
  });
  const [input, setInput] = useState("");
  const historyRef = useRef(createRingInputHistory({ capacity: 50 }));
  const seededHistoryRef = useRef(false);
  const inHistoryNavRef = useRef(false);
  const cancelOpRef = useRef<{ cancel: (() => void) | null; label: string | null }>({ cancel: null, label: null });
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [sessionDir, setSessionDir] = useState<string | null>(null);
  const [activeModel, setActiveModel] = useState<string | undefined>(model);
  const sessionIdRef = useRef<string | null>(null);
  const [remotePhase, setRemotePhase] = useState<RemoteConnectionPhase | null>(remote ? "creating" : null);
  const [spinnerTick, setSpinnerTick] = useState(0);

  useEffect(() => {
    if (remote?.note) setNotice(`Branch prep: ${remote.note}`);
  }, [remote]);

  const remoteLogRef = useRef<((line: string) => void) | null>(null);

  const makeSession = (): TuiSession => {
    if (remote) {
      const debugLog = makeRemoteDebugLogger(
        `api=${remote.apiUrl} ${remote.attachId ? `attach=${remote.attachId}` : `branch=${remote.branch}`} note=${remote.note ?? "(none)"}`,
      );
      remoteLogRef.current = debugLog;
      return createRemoteSession({
        apiUrl: remote.apiUrl,
        jobId: remote.attachId,
        repoUrl: remote.repoUrl,
        branch: remote.branch,
        prompt: remote.attachId ? undefined : prompt?.trim() || undefined,
        model: activeModel,
        title: remote.branch ? `Remote session on ${remote.branch}` : undefined,
        origin: "tui",
        token: async () => (await resolveToken(remote.apiUrl)).token ?? undefined,
        onDebug: debugLog,
      });
    }
    return createLocalSession({
      prompt: prompt?.trim() ?? "",
      cwd,
      model: activeModel,
      scratchDir,
      mode: autonomous ? "autonomous" : "interactive",
      persistSession: true,
    });
  };

  const wireSession = (session: TuiSession): void => {
    sessionRef.current = session;
    // A session without start()/subscribe() means a stale @orchestra/agent-client
    // got loaded (the pre-v1 remote stub had no start). Self-diagnose instead of
    // crashing with a bare TypeError so the user can see where it came from.
    const shape = session as unknown as Record<string, unknown>;
    if (typeof shape.start !== "function" || typeof shape.subscribe !== "function") {
      let resolvedFrom = "unknown";
      try {
        resolvedFrom = import.meta.resolve("@orchestra/agent-client");
      } catch {}
      setError(
        `Stale @orchestra/agent-client loaded — session object (${session.constructor?.name ?? "?"}) has no start().\n` +
          `Module resolved from: ${resolvedFrom}\n` +
          `orca source: ${import.meta.url}\n` +
          `Fix: git pull, then run 'bun install' at the repo root, and launch via orca.cmd (never dist/index.exe).`,
      );
      return;
    }
    session.subscribe((_event: HarnessEvent) => {
       setTranscript(session.getTranscript());
       if (isLocalSession(session)) {
         if (session.sessionDir) setSessionDir(session.sessionDir);
       } else {
         setRemotePhase(session.connectionPhase);
       }
+
      // Seed history once from transcript user messages.
      if (!seededHistoryRef.current && historyRef.current.entries().length === 0) {
        seededHistoryRef.current = true;
        const seed = extractSeedHistoryFromTranscript(session.getTranscript().messages);
        for (const s of seed) historyRef.current.push(s);
      }
     });
      setTranscript(session.getTranscript());
      if (isLocalSession(session)) {
        if (session.sessionDir) setSessionDir(session.sessionDir);
      } else {
        setRemotePhase(session.connectionPhase);
      }
    });
    void session.start().then(() => {
      if (isLocalSession(session)) {
        sessionIdRef.current = session.sessionId ?? null;
        if (session.sessionDir) setSessionDir(session.sessionDir);
      }
    }).catch((err) => {
      const message = (err as Error).message;
      remoteLogRef.current?.(`${new Date().toISOString()} start() FAILED: ${message}\n${(err as Error).stack ?? ""}`);
      setError(message);
      setTranscript(session.getTranscript());
    });
    if (isLocalSession(session) && session.sessionDir) setSessionDir(session.sessionDir);
  };

  useEffect(() => {
    const session = makeSession();
    wireSession(session);
    return () => {
      sessionRef.current = null;
      session.dispose();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [prompt, cwd, activeModel, autonomous, scratchDir, remote]);

  useEffect(() => {
    scrollTranscriptToBottom(scrollRef);
  }, [transcript.messages, notice, error]);

  // Animate the connecting spinner until the remote worker is streaming.
  const remoteConnecting = Boolean(remote && isRemoteConnecting(remotePhase));
  const remoteReady = Boolean(remote && isRemoteReady(remotePhase));
  useEffect(() => {
    if (!remoteConnecting && remotePhase !== "creating") return;
    const timer = setInterval(() => setSpinnerTick((t) => t + 1), 120);
    return () => clearInterval(timer);
  }, [remoteConnecting, remotePhase]);

  const canSubmitLocal =
    transcript.status === "idle" ||
    transcript.status === "needs_human" ||
    transcript.status === "stopped" ||
    transcript.status === "running";

  const canSubmit =
    remote
      ? remoteInputEnabled(remotePhase, transcript.status)
      : canSubmitLocal;

  useKeyboard((key) => {
    if (key.ctrl && key.name === "c") {
      void (async () => {
        const session = sessionRef.current;
        let detachedId: string | null = null;
        if (session) {
          // Remote sessions detach on exit (spec/openspecs/session-attach.md):
          // the sandbox keeps running until /end or its idle timeout. Only
          // local sessions are aborted — their loop dies with this process.
          if (isLocalSession(session)) {
            await session.abort().catch(() => undefined);
          } else {
            detachedId = session.jobId;
          }
          session.dispose();
          sessionRef.current = null;
        }
        runtime.exit();
        if (detachedId) printDetachHint(detachedId);
      })();
      return;
    }

    // If a cancelable slash op is running, Esc cancels it.
    if (key.name === "escape") {
      // Cancel in-flight slash operations only.
      if (cancelOpRef.current.cancel) {
        cancelOpRef.current.cancel();
        return;
      }
    }

    // Navigate input history (Up/Down arrows) when input is focused.
    if ((key.name === "up" || key.name === "down") && canSubmit) {
      inHistoryNavRef.current = true;
      if (key.name === "up") {
        const prev = historyRef.current.up();
        if (prev !== null) setInput(prev);
      } else {
        const next = historyRef.current.down();
        if (next !== null) setInput(next);
        else setInput("");
      }
      return;
    }

    // Scroll transcript while typing (PgUp/PgDn, Ctrl+U/Ctrl+D).
    if (key.name === "pageup" || (key.ctrl && key.name === "u")) {
      scrollTranscriptBy(scrollRef, -4);
      return;
    }
    if (key.name === "pagedown" || (key.ctrl && key.name === "d")) {
      scrollTranscriptBy(scrollRef, 4);
    }
  });

  const refreshTranscript = () => {
    if (sessionRef.current) setTranscript(sessionRef.current.getTranscript());
  };

  const newSession = async () => {
    const prev = sessionRef.current;
    if (prev) {
      try {
        await prev.abort();
      } finally {
        prev.dispose();
      }
    }

    setError(null);
    setNotice(null);
    setTranscript({ messages: [], status: "idle", currentTurnId: 0 });
    setSessionDir(null);
    setRemotePhase(remote ? "creating" : null);

    wireSession(makeSession());
  };

  const submit = async () => {
    const text = input.trim();
    if (!text || !sessionRef.current || !canSubmit) return;

    // Add submitted follow-ups to history (dedupe consecutive). Slash commands are
    // excluded.
    if (!text.startsWith("/")) {
      historyRef.current.push(text);
    }

    const commandResult = await dispatchTuiCommand(text, {
      sessionRef,
      sessionIdRef,
      runtime,
      prompt,
      cwd,
      model: activeModel,
      autonomous,
      scratchDir,
      remotePhase,
      interactiveHuman: true,
      setInput,
      setError,
      setNotice,
      setSessionDir,
      setTranscript,
      setActiveModel,
      newSession,
      refreshTranscript,
    });
    if (commandResult === "handled") return;

    if (isVagueFollowUp(text)) {
      setInput("");
      setNotice("Use /continue to resume the active task (plain 'continue' is not steered).");
      return;
    }

    setInput("");
    setNotice(null);
    setTranscript(sessionRef.current.getTranscript());
    try {
      await sessionRef.current.submitFollowUp(text);
      setTranscript(sessionRef.current.getTranscript());
    } catch (err) {
      setError((err as Error).message);
      setTranscript(sessionRef.current.getTranscript());
    }
  };

  const remoteSession = sessionRef.current && !isLocalSession(sessionRef.current) ? sessionRef.current : null;
  const remoteStatus = remote ? remoteConnectionLabel(remotePhase, remoteSession?.jobId) : null;
  const displayModel = remote
    ? (remoteReady && (transcript.model ?? activeModel) ? (transcript.model ?? activeModel)! : remoteStatus ?? "connecting…")
    : (transcript.model ?? activeModel ?? "local");
  const statusLine = [
    transcript.status,
    remote ? `remote: ${remote.branch ?? "attached"}${remoteSession?.jobId ? ` · session ${remoteSession.jobId}` : ""}${remoteStatus ? ` · ${remoteStatus}` : ""}` : null,
    transcript.contextUsage ? formatContextUsage(transcript.contextUsage) : null,
    cwd ? `cwd: ${cwd}` : "",
    `model: ${displayModel}`,
    "PgUp/PgDn scroll",
    "/copy clipboard",
    remote ? "Ctrl+C detach · /end end session" : "Ctrl+C abort",
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <box flexDirection="column" style={{ width: "100%", height: "100%", padding: 1 }}>
      <box border style={{ padding: 1, marginBottom: 1, flexShrink: 0 }}>
        <text content={`Orchestra Agent${remote ? " · REMOTE" : ""} · ${displayModel}`} />
        {sessionDir ? <text content={`Log: ${sessionDir}/session.log`} /> : null}
        {remote ? <text content={`Debug log: ${REMOTE_TUI_LOG_PATH}`} /> : null}
      </box>

      {remote && !remoteReady && remotePhase && REMOTE_PHASE_TEXT[remotePhase] ? (
        <box border style={{ padding: 1, marginBottom: 1, flexShrink: 0 }}>
          <text
            content={
              remoteConnecting || remotePhase === "creating"
                ? `${SPINNER_FRAMES[spinnerTick % SPINNER_FRAMES.length]} ${REMOTE_PHASE_TEXT[remotePhase]}`
                : `● ${REMOTE_PHASE_TEXT[remotePhase]}`
            }
          />
        </box>
      ) : null}

      <scrollbox
        ref={scrollRef}
        scrollY
        stickyScroll
        stickyStart="bottom"
        flexGrow={1}
        style={{ border: true, minHeight: 10 }}
        viewportOptions={{ width: "100%" }}
        contentOptions={{ width: "100%", flexDirection: "column", padding: 1 }}
      >
        {transcript.messages.map((msg) => (
          <box key={msg.id} flexDirection="column" style={{ marginBottom: 1, width: "100%" }}>
            <text
              content={
                msg.role === "user"
                  ? `You: ${msg.content}`
                  : msg.role === "assistant"
                    ? `Assistant: ${msg.content}${msg.isStreaming ? "▌" : ""}`
                    : msg.role === "tool"
                      ? `⚙ ${msg.toolName}: ${msg.content.slice(0, 500)}`
                      : msg.role === "log"
                      ? `${msg.logLevel === "error" ? "✗ " : ""}${msg.content}`
                      : msg.content
              }
            />
          </box>
        ))}
        {notice ? <text content={notice} /> : null}
        {error ? (
          <box flexDirection="column" style={{ marginBottom: 1, width: "100%" }}>
            <text content={`Error: ${error.split("\n")[0]}`} />
            {error.includes("\n") ? <text content={error.split("\n").slice(1).join("\n")} /> : null}
          </box>
        ) : null}
      </scrollbox>

      <box
        border
        height={3}
        style={{ flexShrink: 0, marginTop: 1, paddingLeft: 1, paddingRight: 1, flexDirection: "row", alignItems: "center" }}
      >
        {remoteConnecting || (remote && remotePhase === "creating") ? (
          <text
            content={`${SPINNER_FRAMES[spinnerTick % SPINNER_FRAMES.length]} ${REMOTE_PHASE_TEXT[remotePhase!]} — Ctrl+C to cancel`}
          />
        ) : remote && !remoteReady ? (
          <text
            content={
              remotePhase === "ended"
                ? "Remote session ended — Ctrl+C to exit, /new to start over"
                : `${REMOTE_PHASE_TEXT[remotePhase!] ?? "Starting remote session…"} — /new to retry, Ctrl+C to cancel`
            }
          />
        ) : (
          <>
            <text content="> " style={{ flexShrink: 0 }} />
            <input
              value={input}
              focused={canSubmit}
              onInput={(value) => setInput(value)}
              onSubmit={() => void submit()}
              placeholder={canSubmit ? "Message or /help…" : "Waiting for agent…"}
              style={{ flexGrow: 1, width: "100%" }}
            />
          </>
        )}
      </box>

      <box style={{ marginTop: 1, flexShrink: 0 }}>
        <text content={statusLine} />
      </box>
    </box>
  );
}
