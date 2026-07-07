/** @jsxImportSource @opentui/react */
import { useEffect, useRef, useState, type RefObject } from "react";
import type { ScrollBoxRenderable } from "@opentui/core";
import { useKeyboard } from "@bunli/tui";
import { useRuntime } from "@bunli/runtime/app";
import { createLocalSession, type RunnableSession } from "@orchestra/agent-client";
import type { HarnessEvent } from "@orchestra/agent-client";
import type { TranscriptState } from "@orchestra/agent-client";

export interface AgentTuiProps {
  prompt?: string;
  cwd?: string;
  model?: string;
  autonomous?: boolean;
  scratchDir?: string;
}

const HELP_TEXT =
  "/model <id> switch model · /models list deployments · /help commands · /exit quit";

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

export function AgentTuiApp({ prompt, cwd, model, autonomous, scratchDir }: AgentTuiProps) {
  const runtime = useRuntime();
  const sessionRef = useRef<RunnableSession | null>(null);
  const scrollRef = useRef<ScrollBoxRenderable | null>(null);
  const [transcript, setTranscript] = useState<TranscriptState>({
    messages: [],
    status: "idle",
    currentTurnId: 0,
  });
  const [input, setInput] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [sessionDir, setSessionDir] = useState<string | null>(null);

  useEffect(() => {
    const session = createLocalSession({
      prompt: prompt?.trim() ?? "",
      cwd,
      model,
      scratchDir,
      mode: autonomous ? "autonomous" : "interactive",
      persistSession: true,
      onEvent: (_event: HarnessEvent) => {
        setTranscript(session.getTranscript());
        if (session.sessionDir) setSessionDir(session.sessionDir);
      },
    });
    sessionRef.current = session;

    void session.start().catch((err) => {
      setError((err as Error).message);
      setTranscript(session.getTranscript());
    });
    if (session.sessionDir) setSessionDir(session.sessionDir);

    return () => session.dispose();
  }, [prompt, cwd, model, autonomous, scratchDir]);

  useEffect(() => {
    scrollTranscriptToBottom(scrollRef);
  }, [transcript.messages, notice, error]);

  useKeyboard((key) => {
    if (key.ctrl && key.name === "c") {
      void sessionRef.current?.abort().finally(() => runtime.exit());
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

  const canSubmit =
    transcript.status === "idle" ||
    transcript.status === "needs_human" ||
    transcript.status === "stopped" ||
    transcript.status === "running";

  const refreshTranscript = () => {
    if (sessionRef.current) setTranscript(sessionRef.current.getTranscript());
  };

  const submit = async () => {
    const text = input.trim();
    if (!text || !sessionRef.current) return;

    if (text === "/exit") {
      await sessionRef.current.abort();
      runtime.exit();
      return;
    }

    if (text === "/help") {
      setNotice(HELP_TEXT);
      setInput("");
      return;
    }

    if (text === "/models") {
      try {
        const models = await sessionRef.current.listModels();
        setNotice(models.length ? `Models: ${models.join(", ")}` : "No models found");
        setError(null);
      } catch (err) {
        setError((err as Error).message);
      }
      setInput("");
      return;
    }

    if (text.startsWith("/model")) {
      const modelId = text.slice("/model".length).trim();
      if (!modelId) {
        setNotice("Usage: /model <deployment-id>  (try /models to list)");
        setInput("");
        return;
      }
      try {
        const label = await sessionRef.current.setModel(modelId);
        refreshTranscript();
        setNotice(`Switched to ${label}`);
        setError(null);
      } catch (err) {
        setError((err as Error).message);
      }
      setInput("");
      return;
    }

    setInput("");
    setNotice(null);
    setTranscript(sessionRef.current.getTranscript());
    await sessionRef.current.submitFollowUp(text);
    setTranscript(sessionRef.current.getTranscript());
  };

  const activeModel = transcript.model ?? model ?? "not connected";
  const statusLine = [
    transcript.status,
    cwd ? `cwd: ${cwd}` : "",
    `model: ${activeModel}`,
    "PgUp/PgDn scroll",
    "wheel scroll",
    "Ctrl+C abort",
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <box flexDirection="column" style={{ width: "100%", height: "100%", padding: 1 }}>
      <box border style={{ padding: 1, marginBottom: 1, flexShrink: 0 }}>
        <text content={`Orchestra Agent · ${activeModel}`} />
        {sessionDir ? <text content={`Log: ${sessionDir}/session.log`} /> : null}
      </box>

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
        <text content="> " style={{ flexShrink: 0 }} />
        <input
          value={input}
          focused={canSubmit}
          onInput={(value) => setInput(value)}
          onSubmit={() => void submit()}
          placeholder={canSubmit ? "Message or /help…" : "Starting session…"}
          style={{ flexGrow: 1, width: "100%" }}
        />
      </box>

      <box style={{ marginTop: 1, flexShrink: 0 }}>
        <text content={statusLine} />
      </box>
    </box>
  );
}
