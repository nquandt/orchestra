import type { RunnableSession, TranscriptState } from "@orchestra/agent-client";
import type { TuiCommandDeps } from "../tui-commands.js";

export interface TuiTestHarness {
  deps: TuiCommandDeps;
  getNotice: () => string;
  getError: () => string;
  getSubmitted: () => string;
  getTranscript: () => TranscriptState;
}

export function createTuiTestHarness(overrides: Partial<TuiCommandDeps> = {}): TuiTestHarness {
  let notice = "";
  let error = "";
  let submitted = "";
  let transcript: TranscriptState = {
    messages: [],
    status: "idle",
    currentTurnId: 0,
  };

  const deps: TuiCommandDeps = {
    sessionRef: { current: null },
    sessionIdRef: { current: null },
    runtime: { exit: () => {} },
    cwd: process.cwd(),
    setInput: () => {},
    setError: (value) => {
      error = value ?? "";
    },
    setNotice: (value) => {
      notice = value ?? "";
    },
    setSessionDir: () => {},
    setTranscript: (value) => {
      transcript = typeof value === "function" ? value(transcript) : value;
    },
    newSession: async () => {},
    refreshTranscript: () => {},
    ...overrides,
  };

  return {
    deps,
    getNotice: () => notice,
    getError: () => error,
    getSubmitted: () => submitted,
    getTranscript: () => transcript,
  };
}

export function withActiveSession(
  harness: TuiTestHarness,
  session: Partial<RunnableSession>,
): TuiTestHarness {
  harness.deps.sessionRef.current = session as RunnableSession;
  return harness;
}
