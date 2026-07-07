/**
 * Remote session stub — full SSE relay implemented when `orca agent --remote` ships.
 *
 * Flow (future):
 * 1. POST /api/jobs or /api/tasks/{id}/run → jobId
 * 2. GET /api/jobs/{id}/events/stream (SSE) → HarnessEvent
 * 3. POST /api/jobs/{id}/follow-up on submitFollowUp()
 * 4. POST /api/jobs/{id}/cancel on abort()
 */

import type { HarnessEvent } from "@orchestra/harness";
import { createEmptyTranscript } from "../event-reducer.js";
import type { AgentSessionClient, HarnessStatus, RemoteSessionOptions, TranscriptState } from "../transcript-types.js";

export function createRemoteSession(_opts: RemoteSessionOptions): AgentSessionClient {
  return new RemoteSessionStub();
}

class RemoteSessionStub implements AgentSessionClient {
  readonly mode = "remote" as const;
  readonly status: HarnessStatus = "idle";

  subscribe(_handler: (event: HarnessEvent) => void): () => void {
    return () => {};
  }

  getTranscript(): TranscriptState {
    return createEmptyTranscript();
  }

  async submitFollowUp(_text: string): Promise<void> {
    throw new Error("Remote sessions are not implemented yet. Use `orca agent` locally or the web UI.");
  }

  async abort(): Promise<void> {}

  dispose(): void {}
}
