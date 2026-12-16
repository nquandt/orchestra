import { useEffect, useMemo, useSyncExternalStore, type ReactNode } from "react";
import { SessionStore } from "@orchestra/client-core/store.ts";
import type { ApprovalMode, ModelChoice, RequestDecision, SessionSnapshot, StreamEvent } from "@orchestra/client-core/types.ts";
import { Composer } from "./composer.tsx";
import { FailurePanel } from "./failure-panel.tsx";
import { RequestCard } from "./requests.tsx";
import { Transcript, type TranscriptView } from "./transcript.tsx";
import { visibleFailure, type PromptText } from "../lib/prompt-text.ts";

/** The live operations shared by Sand and apps that host Sand sessions. */
export interface SessionChatApi {
  subscribe(id: string, after: number, onEvent: (event: StreamEvent) => void): () => void;
  markRead(id: string): Promise<void>;
  sendPrompt(id: string, text: string, intent: "queue" | "steer"): Promise<void>;
  cancelPrompt(id: string, promptId: string): Promise<void>;
  configure(id: string, settings: { model: string }): Promise<void>;
  setApprovalMode(id: string, approvalMode: ApprovalMode): Promise<void>;
  retryPrompt(id: string, promptId: string, model?: string): Promise<void>;
  answerRequest(id: string, requestId: string, decision: RequestDecision): Promise<void>;
}

/** Keeps the snapshot and durable stream in the same store, reloading only after a resync frame. */
export function useSessionStore(snapshot: SessionSnapshot, api: SessionChatApi, onResync: () => void): SessionStore {
  const store = useMemo(() => new SessionStore(snapshot), [snapshot]);
  useSyncExternalStore(store.subscribeMeta, () => store.metaVersion);
  useEffect(() => api.subscribe(snapshot.session.id, store.lastSeq, (event) => {
    if (event.type === "resync") onResync();
    else store.apply(event);
  }), [api, snapshot.session.id, store, onResync]);
  useEffect(() => { void api.markRead(snapshot.session.id); }, [api, snapshot.session.id, store.session.status, store.session.attention]);
  return store;
}

/** Shared requests, transcript, failure recovery, queue, and composer used by both web apps. */
export function SessionConversation({
  store,
  api,
  models,
  focusId,
  onOpenPane,
  onShowItem,
  beforeTranscript,
  requestsAboveComposer = false,
  aboveComposer,
  composerFixedHeight = false,
  view,
  requestsTitle,
  requestPresentation,
  composerPlaceholder,
  onStop,
  promptText,
}: {
  store: SessionStore;
  api: SessionChatApi;
  models: ModelChoice[];
  focusId?: string;
  onOpenPane?: (paneId: string) => void;
  onShowItem?: (itemId?: string) => void;
  beforeTranscript?: ReactNode;
  /** Show the open requests between the transcript and the composer, next to the answer box, not above the transcript. */
  requestsAboveComposer?: boolean;
  /** A notice between the transcript and the composer. */
  aboveComposer?: ReactNode;
  /** The prompt box keeps one height and scrolls, so the composer does not grow while typing. */
  composerFixedHeight?: boolean;
  /** The detail level of the transcript and its hooks (transcript.tsx). */
  view?: TranscriptView;
  /** A heading over the open requests, for example "The lead asks you". */
  requestsTitle?: string;
  /** A styled question block for the lead's thread view. */
  requestPresentation?: "lead";
  /** An explicit composer prompt, such as a lead-thread reply. */
  composerPlaceholder?: string;
  /** Stop the active lead turn from its composer. */
  onStop?: () => void;
  /** The text of each prompt in the queue and of a failed prompt (the transcript: `view.userText`). */
  promptText?: PromptText;
}) {
  const id = store.session.id;
  const failure = store.failure && visibleFailure(store.failure, promptText);
  const ended = store.session.status === "archived";
  const requests = store.requests.length > 0 && !ended && (
    <div className={`scrollbar-thin max-h-[55%] shrink-0 overflow-y-auto px-4 py-2 sm:px-6 ${requestPresentation === "lead" ? "" : `space-y-2 ${requestsAboveComposer ? "border-t" : "border-b"} border-border bg-background`}`} aria-label="Open requests">
      <div className="mx-auto max-w-reading space-y-2">
        {requestsTitle && requestPresentation !== "lead" && <h2 className="text-xs font-medium text-warn">{requestsTitle}</h2>}
        {store.requests.map((request) => (
          <RequestCard key={request.id} req={request} presentation={requestPresentation} onAnswer={(decision) => void api.answerRequest(id, request.id, decision)}
            onShow={request.toolCallItemId ? () => onShowItem?.(request.toolCallItemId) : undefined} />
        ))}
      </div>
    </div>
  );
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      {!requestsAboveComposer && requests}
      <Transcript store={store} focusId={focusId} onOpenPane={onOpenPane} before={beforeTranscript} view={view} />
      {requestsAboveComposer && requests}
      {aboveComposer}
      {!ended && (
        <Composer session={store.session} queue={store.queue} promptText={promptText} usage={store.usage} models={models} fixedHeight={composerFixedHeight}
          above={failure && <FailurePanel key={failure.promptId} failure={failure} models={models}
            onRetry={(promptId, model) => api.retryPrompt(id, promptId, model)} />}
          placeholder={composerPlaceholder} onStop={onStop}
          onModel={(model) => api.configure(id, { model})}
          onApprovalMode={(mode) => api.setApprovalMode(id, mode)}
          onSend={(text, intent) => { void api.sendPrompt(id, text, intent); }}
          onCancelQueued={(promptId) => { void api.cancelPrompt(id, promptId); }} />
      )}
    </div>
  );
}
