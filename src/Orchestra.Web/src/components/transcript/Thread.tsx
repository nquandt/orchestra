import {
  AssistantRuntimeProvider,
  ComposerPrimitive,
  MessagePrimitive,
  ThreadPrimitive,
  useAuiState,
  useExternalStoreRuntime,
  type ThreadMessageLike,
} from '@assistant-ui/react';
import { ArrowDown, Bot, SendHorizontal, User } from 'lucide-react';
import { useMemo, type ReactNode } from 'react';
import { cn } from '../../lib/cn';
import { Button } from '../ui';
import { toThreadMessages } from './adapter';
import { OriginBadge, TextPart, TOOL_COMPONENTS } from './parts';

/**
 * The agent transcript as a chat surface, via assistant-ui's external-store
 * runtime.
 *
 * `useExternalStoreRuntime` is the adapter that does **not** require handing
 * state ownership over, which is the only reason assistant-ui is usable here at
 * all: transcript state belongs to `RemoteSession` from `@orchestra/agent-client`,
 * which replays the event log and then resumes the SSE stream, and which the TUI
 * shares. assistant-ui renders that state; it does not own it, and no message
 * ever round-trips through an assistant-ui store.
 *
 * The transcript is deliberately **not** in TanStack Query. It is push, not poll;
 * Query owns the metadata around it (session, repos, identity). Putting a stream
 * behind a cache means two things believing they own one truth.
 */
export function Thread({
  messages,
  showLogs,
  isRunning,
  onSend,
  canSend,
  composerPlaceholder,
  composerNote,
  empty,
}: {
  messages: import('@orchestra/agent-client/remote').TranscriptMessage[];
  showLogs: boolean;
  isRunning: boolean;
  onSend: (text: string) => Promise<void>;
  /**
   * Whether this person may steer the session.
   *
   * A viewer-shared session is readable but not steerable. The API refuses the
   * follow-up with 403 regardless — this is about not presenting an input whose
   * only possible outcome is a refusal.
   */
  canSend: boolean;
  composerPlaceholder: string;
  composerNote: ReactNode;
  empty: ReactNode;
}) {
  const converted = useMemo(
    () => toThreadMessages(messages, { showLogs }),
    [messages, showLogs],
  );

  const runtime = useExternalStoreRuntime<ThreadMessageLike>({
    messages: converted,
    isRunning,
    // `isDisabled` disables the composer input itself, which is what we want for
    // a viewer: the box is visibly unavailable rather than accepting text that
    // cannot be sent.
    isDisabled: !canSend,
    convertMessage: (m) => m,
    onNew: async (message) => {
      // Belt and braces. `isDisabled` already prevents the composer submitting,
      // but `onNew` is the only place a message can actually leave the client, so
      // the access check is repeated at the boundary rather than trusted from the
      // component that rendered the button.
      if (!canSend) return;
      const text = message.content
        .filter((p): p is { type: 'text'; text: string } => p.type === 'text')
        .map((p) => p.text)
        .join('\n')
        .trim();
      if (text) await onSend(text);
    },
  });

  return (
    <AssistantRuntimeProvider runtime={runtime}>
      <ThreadPrimitive.Root className="flex min-h-0 flex-1 flex-col">
        <ThreadPrimitive.Viewport
          autoScroll
          className="relative flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto py-3"
        >
          {/* Driven from our own converted list rather than from the runtime's
              `isEmpty`. `ThreadPrimitive.Empty` is deprecated and rendered
              nothing at all here, and its replacement did no better — an empty
              transcript showed a blank panel instead of "Connecting to session…".
              We already know the message count, so asking the runtime for it
              buys nothing but a dependency on an API that did not work. */}
          {converted.length === 0 && (
            <div className="flex flex-1 items-center justify-center py-16 text-center text-sm text-muted-foreground">
              {empty}
            </div>
          )}

          <ThreadPrimitive.Messages
            components={{ UserMessage, AssistantMessage }}
          />

          {/* Reserves space so the last message is never flush against the composer. */}
          <div className="min-h-4 shrink-0" />

          <ThreadPrimitive.ScrollToBottom asChild>
            <Button
              variant="outline"
              size="icon"
              aria-label="Scroll to latest"
              className="sticky bottom-2 self-center rounded-full bg-card shadow-lg disabled:invisible"
            >
              <ArrowDown />
            </Button>
          </ThreadPrimitive.ScrollToBottom>
        </ThreadPrimitive.Viewport>

        <Composer note={composerNote} placeholder={composerPlaceholder} canSend={canSend} />
      </ThreadPrimitive.Root>
    </AssistantRuntimeProvider>
  );
}

function Avatar({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div
      className={cn(
        'flex size-7 shrink-0 items-center justify-center rounded-full [&_svg]:size-4',
        className,
      )}
    >
      {children}
    </div>
  );
}

function UserMessage() {
  return (
    <MessagePrimitive.Root className="flex gap-2.5">
      <Avatar className="bg-role-user/20 text-role-user">
        <User />
      </Avatar>
      <div className="min-w-0 flex-1">
        <div className="mb-0.5 flex items-center gap-1.5 text-xs text-muted-foreground">
          <span className="font-medium text-foreground">You</span>
          <MessageOrigin />
        </div>
        <div className="rounded-lg rounded-tl-sm bg-secondary/60 px-3 py-2 text-sm whitespace-pre-wrap break-words">
          <MessagePrimitive.Parts />
        </div>
      </div>
    </MessagePrimitive.Root>
  );
}

function MessageOrigin() {
  // Selects a primitive rather than an object, per useAuiState's contract — an
  // object literal here would allocate a new reference and re-render on every
  // store update, which during a stream is every delta.
  const origin = useAuiState((s) => s.message.metadata?.custom?.origin);
  return <OriginBadge origin={origin} />;
}

function AssistantMessage() {
  return (
    <MessagePrimitive.Root className="flex gap-2.5">
      <Avatar className="bg-role-assistant/20 text-role-assistant">
        <Bot />
      </Avatar>
      <div className="min-w-0 flex-1">
        <div className="mb-0.5 text-xs font-medium text-foreground">Agent</div>
        <MessagePrimitive.Parts components={{ Text: TextPart, tools: TOOL_COMPONENTS }} />
      </div>
    </MessagePrimitive.Root>
  );
}

function Composer({
  note,
  placeholder,
  canSend,
}: {
  note: ReactNode;
  placeholder: string;
  canSend: boolean;
}) {
  return (
    <div className="shrink-0 border-t border-border bg-background pb-3 pt-2">
      <div className="mb-1.5 text-xs text-muted-foreground">{note}</div>
      <ComposerPrimitive.Root className="flex items-end gap-2">
        <ComposerPrimitive.Input
          rows={2}
          autoFocus={canSend}
          placeholder={placeholder}
          submitOnEnter={false}
          className={cn(
            'max-h-40 min-h-11 flex-1 resize-y rounded-md border border-input bg-card px-2.5 py-2 text-sm',
            'placeholder:text-muted-foreground/70 focus:border-ring focus:outline-none',
            'disabled:cursor-not-allowed disabled:opacity-60',
          )}
        />
        {/* Rendered only when steering is permitted. A disabled Send would still
            advertise an action a viewer cannot take; absent is the honest state. */}
        {canSend && (
          <ComposerPrimitive.Send asChild>
            <Button className="mb-0.5" aria-label="Send message">
              <SendHorizontal />
              Send
            </Button>
          </ComposerPrimitive.Send>
        )}
      </ComposerPrimitive.Root>
    </div>
  );
}
