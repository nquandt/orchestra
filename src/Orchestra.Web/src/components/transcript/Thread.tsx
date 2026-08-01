import { ArrowDown, Bot, SendHorizontal, User } from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { TranscriptMessage } from '@orchestra/agent-client/remote';
import { cn } from '../../lib/cn';
import { Badge, Button, Textarea } from '../ui';
import { toThreadMessages, type ThreadPart, type UiMessage } from './adapter';
import { SystemNotePart, TextPart, ToolPart, WorkerLogPart } from './parts';
import { SYSTEM_NOTE_TOOL, WORKER_LOG_TOOL } from './adapter';

/**
 * The agent transcript as a chat surface.
 *
 * ## Why this is not assistant-ui
 *
 * The spec (`spec/openspecs/web-redesign.md`) proposed assistant-ui over
 * `useExternalStoreRuntime`, and that was the right shape: Orchestra owns
 * transcript state in `RemoteSession`, which replays the event log and then
 * resumes an SSE stream, and the external-store runtime is the adapter that
 * renders someone else's state without taking ownership of it.
 *
 * It does not work at the versions available. `useExternalStoreRuntime` updates
 * its runtime core correctly when the `messages` array changes — the core's own
 * `thread.getState().messages` goes from 1 to 3 — but `ThreadPrimitive.Messages`
 * never re-renders, so the UI is frozen at whatever was present on first mount.
 * For a live agent transcript that is total: the thread mounts empty, the event
 * log replays, and nothing ever appears.
 *
 * This was reproduced in about thirty lines using only assistant-ui's own API,
 * with no Orchestra code involved, on both **0.15.1** and **0.14.29**, under
 * React 19.2. Since the failure is in the rendering primitives rather than in
 * the store adapter, there was no configuration of ours that could route around
 * it.
 *
 * So the goal survives and the library does not. Everything assistant-ui was
 * chosen to provide is still here and is now ours: turn grouping, collapsed tool
 * and log affordances, streaming carets, markdown with copy-able code, and
 * auto-scroll that yields to the user. `adapter.ts` still speaks in message
 * parts, so the shape assistant-ui wanted is intact if a fixed release makes it
 * worth revisiting — see the handoff.
 *
 * The transcript is deliberately **not** in TanStack Query. It is push, not poll;
 * Query owns the metadata around it. Putting a stream behind a cache means two
 * things believing they own one truth.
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
  messages: TranscriptMessage[];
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
  const turns = useMemo(() => toThreadMessages(messages, { showLogs }), [messages, showLogs]);
  const viewportRef = useRef<HTMLDivElement>(null);

  /**
   * Whether the viewport is pinned to the bottom.
   *
   * This is a **ref, not state**, and that is load-bearing. Auto-scrolling writes
   * `scrollTop`, which fires a scroll event, which re-reads the position. If that
   * read set React state, every scroll would re-render, every render would
   * re-scroll, and the two would drive each other: the first version of this
   * hung the page hard enough that the tab stopped responding. Nothing here needs
   * to re-render when the position changes — only the jump-to-latest button does,
   * and it gets its own state, set from the same handler and only when the value
   * actually flips.
   */
  const stuckRef = useRef(true);
  const [showJump, setShowJump] = useState(false);

  const onScroll = useCallback(() => {
    const el = viewportRef.current;
    if (!el) return;
    const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 48;
    stuckRef.current = atBottom;
    setShowJump((prev) => (prev === !atBottom ? prev : !atBottom));
  }, []);

  // Keyed on the content, not on every render, so a render caused by anything
  // else cannot yank the viewport. A layout effect so the scroll lands in the
  // same frame as the new content and there is no visible jump.
  useLayoutEffect(() => {
    const el = viewportRef.current;
    if (el && stuckRef.current) el.scrollTop = el.scrollHeight;
  }, [turns]);

  const scrollToBottom = () => {
    const el = viewportRef.current;
    if (!el) return;
    stuckRef.current = true;
    setShowJump(false);
    el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div
        ref={viewportRef}
        onScroll={onScroll}
        className="relative flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto py-3"
      >
        {turns.length === 0 ? (
          <div className="flex flex-1 items-center justify-center py-16 text-center text-sm text-muted-foreground">
            {empty}
          </div>
        ) : (
          turns.map((turn) => <Turn key={turn.id} turn={turn} />)
        )}

        {/* Keeps the last message clear of the composer. */}
        <div className="min-h-2 shrink-0" />
      </div>

      {showJump && turns.length > 0 && (
        <div className="relative">
          <Button
            variant="outline"
            size="icon"
            aria-label="Scroll to latest"
            onClick={scrollToBottom}
            className="absolute -top-11 left-1/2 -translate-x-1/2 rounded-full bg-card shadow-lg"
          >
            <ArrowDown />
          </Button>
        </div>
      )}

      <Composer
        note={composerNote}
        placeholder={composerPlaceholder}
        canSend={canSend}
        isRunning={isRunning}
        onSend={onSend}
      />
    </div>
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

function Turn({ turn }: { turn: UiMessage }) {
  if (turn.role === 'user') {
    const text = turn.parts.map((p) => (p.type === 'text' ? p.text : '')).join('');
    return (
      <div className="flex gap-2.5">
        <Avatar className="bg-role-user/20 text-role-user">
          <User />
        </Avatar>
        <div className="min-w-0 flex-1">
          <div className="mb-0.5 flex items-center gap-1.5 text-xs text-muted-foreground">
            <span className="font-medium text-foreground">You</span>
            {/* Which client sent this follow-up. What makes a session driven from
                both the portal and a TUI legible rather than confusing. */}
            {turn.origin && <Badge variant="outline">from {turn.origin}</Badge>}
          </div>
          <div className="whitespace-pre-wrap break-words rounded-lg rounded-tl-sm bg-secondary/60 px-3 py-2 text-sm">
            {text}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="flex gap-2.5">
      <Avatar className="bg-role-assistant/20 text-role-assistant">
        <Bot />
      </Avatar>
      <div className="min-w-0 flex-1">
        <div className="mb-0.5 flex items-center gap-1.5 text-xs">
          <span className="font-medium text-foreground">Agent</span>
          {turn.model && <span className="text-muted-foreground">{turn.model}</span>}
        </div>
        {turn.parts.map((part, i) => (
          <Part key={`${turn.id}:${i}`} part={part} streaming={turn.isStreaming && i === turn.parts.length - 1} />
        ))}
      </div>
    </div>
  );
}

function Part({ part, streaming }: { part: ThreadPart; streaming: boolean }) {
  if (part.type === 'text') return <TextPart text={part.text} streaming={streaming} />;
  if (part.toolName === WORKER_LOG_TOOL) return <WorkerLogPart result={part.result} isError={part.isError} />;
  if (part.toolName === SYSTEM_NOTE_TOOL) return <SystemNotePart result={part.result} isError={part.isError} />;
  return (
    <ToolPart
      toolName={part.toolName}
      argsText={part.argsText}
      result={part.result}
      isError={part.isError}
    />
  );
}

function Composer({
  note,
  placeholder,
  canSend,
  isRunning,
  onSend,
}: {
  note: ReactNode;
  placeholder: string;
  canSend: boolean;
  isRunning: boolean;
  onSend: (text: string) => Promise<void>;
}) {
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    if (canSend) inputRef.current?.focus();
  }, [canSend]);

  const submit = async () => {
    const body = text.trim();
    // The access check lives here, at the only point a message can leave the
    // client, rather than only on the button that normally triggers it.
    if (!body || !canSend || sending) return;
    setSending(true);
    setText('');
    try {
      await onSend(body);
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="shrink-0 border-t border-border bg-background pb-3 pt-2">
      <div className="mb-1.5 flex items-center gap-2 text-xs text-muted-foreground">
        <span>{note}</span>
        {isRunning && <span className="text-warning">agent is working…</span>}
        {canSend && <span className="ml-auto opacity-70">⌘/Ctrl+Enter to send</span>}
      </div>
      <div className="flex items-end gap-2">
        <Textarea
          ref={inputRef}
          rows={2}
          value={text}
          disabled={!canSend}
          placeholder={placeholder}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
              e.preventDefault();
              void submit();
            }
          }}
          className="max-h-40 min-h-11 flex-1"
        />
        {/* Rendered only when steering is permitted. A disabled Send still
            advertises an action a viewer cannot take; absent is the honest state. */}
        {canSend && (
          <Button
            className="mb-0.5"
            aria-label="Send message"
            disabled={!text.trim() || sending}
            onClick={() => void submit()}
          >
            <SendHorizontal />
            {sending ? 'Sending…' : 'Send'}
          </Button>
        )}
      </div>
    </div>
  );
}
