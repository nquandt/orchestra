export { createLocalSession, type RunnableSession } from "./local-session.js";
export { ORCA_HOME, SESSIONS_DIR, SessionStore } from "./session-store.js";
export type { HarnessEvent } from "@orchestra/harness";
export { createRemoteSession } from "./remote/remote-session.js";
export { applyHarnessEvents, reduceHarnessEvent, createEmptyTranscript } from "./event-reducer.js";
export type {
  AgentSessionClient,
  LocalSessionOptions,
  RemoteSessionOptions,
  TranscriptMessage,
  TranscriptState,
  HarnessStatus,
} from "./transcript-types.js";
