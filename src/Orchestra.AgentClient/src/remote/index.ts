export { createRemoteSession, RemoteSession, type RemoteConnectionPhase } from "./remote-session.js";
export { mapJobEventToHarnessEvent, describeJobLifecycleEvent, parseEventLogEntry } from "./remote-session.js";
export type { RemoteSessionOptions } from "../transcript-types.js";
export { applyHarnessEvents, reduceHarnessEvent, createEmptyTranscript } from "../event-reducer.js";
export type { TranscriptMessage, TranscriptState, HarnessStatus } from "../transcript-types.js";
