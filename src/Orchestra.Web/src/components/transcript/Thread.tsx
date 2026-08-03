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
          {/* Driven from our own converted list rather than the runtime's
              `isEmpty`. `ThreadPrimitive.Empty` is deprecated, and we already
              know the count synchronously — which matters here, because the
              runtime's view of the messages settles a tick later and an empty
              state that flickers on every mount is worse than none. */}
          {converted.length === 0 && (
            <div className="flex flex-1 items-center justify-center py-16 text-center text-sm text-muted-foreground">
              {empty}
            </div>
          )}

          {/* MESSAGE_COMPONENTS is a module constant, and that is load-bearing —
              see the note above the constant. */}
          <ThreadPrimitive.Messages components={MESSAGE_COMPONENTS} />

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

/**
 * The message components, hoisted to a module constant.
 *
 * **Do not inline this back into the JSX.** `ThreadPrimitive.Messages` is wrapped
 * in `memo` with a custom comparator that compares the *individual* component
 * identities inside `components` rather than the object itself. Pass a fresh
 * object literal holding stable components and the comparator reports "nothing
 * changed" on every parent render, so the list never re-renders after its first
 * mount — which, since the transcript mounts before `RemoteSession` has replayed
 * the event log, means it is stuck rendering an empty thread forever.
 *
 * The failure is silent and looks exactly like a broken library: the store is
 * correct, `s.thread.messages.length` is right, and the DOM is empty. It cost
 * this project a wrong conclusion once already — assistant-ui was removed and
 * reimplemented by hand before the real cause was found.
 *
 * Note that an *unstable* components object whose members are also unstable
 * (inline arrows) accidentally works, because then the comparator sees a change.
 * That is what made a minimal reproduction render correctly while the real
 * component did not.
 */
const MESSAGE_COMPONENTS = { UserMessage, AssistantMessage };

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
