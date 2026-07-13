export { createLocalSession, type RunnableSession } from "./local-session.js";
export { ORCA_HOME, SESSIONS_DIR, SessionStore } from "./session-store.js";
export type { HarnessEvent } from "@orchestra/harness";
export { createRemoteSession, RemoteSession, type RemoteConnectionPhase } from "./remote/remote-session.js";
export { applyHarnessEvents, reduceHarnessEvent, createEmptyTranscript } from "./event-reducer.js";
export { formatContextUsage, formatCompactionMessage } from "./context-format.js";
export { rehydrateHistoryFromEvents } from "./resume.js";
export { buildContinuePrompt, extractContinuationHint, isVagueFollowUp } from "@orchestra/harness";
export { buildValidateResolvePrompt } from "@orchestra/harness";
export type { ValidateRunReport, ValidateStepReport } from "@orchestra/harness";
export type {
  AgentSessionClient,
  LocalSessionOptions,
  RemoteSessionOptions,
  TranscriptMessage,
  TranscriptState,
  ContextUsage,
  HarnessStatus,
} from "./transcript-types.js";
