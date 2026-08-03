import type { ThreadMessageLike } from '@assistant-ui/react';
import type { TranscriptMessage } from '@orchestra/agent-client/remote';

/**
 * Tool names that are not really tools — they are Orchestra transcript roles
 * carried through assistant-ui's tool-call part, which is the only part type
 * that can hold a name, a body, an error flag and a collapsed presentation.
 *
 * The `__orchestra` prefix cannot collide with a real tool: agent tools are
 * named from the harness's tool registry and none of them start with an
 * underscore.
 */
export const WORKER_LOG_TOOL = '__orchestra_worker_log';
export const SYSTEM_NOTE_TOOL = '__orchestra_system';

/** Strips credentials that can appear in worker stdout and tool output. */
export function redactSecrets(text: string): string {
  return text
    .replace(/github_pat_[A-Za-z0-9_]+/g, 'github_pat_[REDACTED]')
    .replace(/ghp_[A-Za-z0-9]+/g, 'ghp_[REDACTED]')
    .replace(/https:\/\/x-access-token:[^@\s/]+@/gi, 'https://x-access-token:[REDACTED]@')
    .replace(/https:\/\/pat:[^@\s/]+@/gi, 'https://pat:[REDACTED]@');
}

/**
 * Orchestra's transcript → assistant-ui's message model.
 *
 * ## Why grouping, rather than one assistant-ui message per TranscriptMessage
 *
 * `TranscriptMessage` is a flat log: an agent turn arrives as an assistant
 * message, then a tool message, then more assistant text, then some worker log
 * lines, all as siblings. Rendered one-per-row that reads as a dozen separate
 * speakers taking turns, which is what the old feed looked like.
 *
 * assistant-ui models a turn as one message with ordered *parts*, which is both
 * how a modern chat surface reads and, as it happens, what actually occurred:
 * the agent said something, called a tool, and said something else, all in one
 * turn. So a user message starts a new user message, and every non-user message
 * after it accumulates into a single assistant message as ordered parts.
 *
 * ## WQ-03: where worker logs go
 *
 * **They stay in the thread, in position.** This is the decision the redesign
 * turns on, and it went the way it did because the ordering *is* the
 * information. When an agent is stuck, what you need to know is which log lines
 * fell between which tool call and which piece of assistant text. A drawer keeps
 * every line and throws that away — it looks like a tidier UI and is a worse
 * debugger.
 *
 * What was wrong with the old treatment was not the position but the weight:
 * stdout was rendered at the same visual level as the agent's own words. Here a
 * log run becomes one collapsed part that says how many lines it holds, so it
 * costs a row instead of a screen, and the existing "Worker logs" toggle still
 * removes them entirely.
 *
 * Consecutive log lines are coalesced into one part for the same reason — 200
 * separate collapsed cards would be no better than 200 lines.
 */
export function toThreadMessages(
  messages: TranscriptMessage[],
  opts: { showLogs: boolean },
): ThreadMessageLike[] {
  const source = opts.showLogs ? messages : messages.filter((m) => m.role !== 'log');
  const out: ThreadMessageLike[] = [];

  // The assistant message currently being accumulated, and its mutable parts.
  let parts: NonNullable<ThreadMessageLike['content']> & unknown[] = [];
  let firstId: string | null = null;
  let running = false;
  let model: string | undefined;

  const flush = () => {
    if (firstId === null || parts.length === 0) {
      parts = [];
      firstId = null;
      running = false;
      model = undefined;
      return;
    }
    out.push({
      role: 'assistant',
      id: firstId,
      content: parts,
      // `running` drives assistant-ui's in-flight affordances (the caret, and a
      // composer that knows a turn is still going).
      status: running ? { type: 'running' } : { type: 'complete', reason: 'stop' },
      metadata: { custom: { model } },
    });
    parts = [];
    firstId = null;
    running = false;
    model = undefined;
  };

  for (const m of source) {
    if (m.role === 'user') {
      flush();
      out.push({
        role: 'user',
        id: m.id,
        content: [{ type: 'text', text: m.content }],
        // `origin` is what makes a multi-client session legible — it says whether
        // this follow-up came from the web portal or somebody's TUI. Carried in
        // metadata and rendered by the user-message component.
        metadata: { custom: { origin: m.origin } },
      });
      continue;
    }

    if (firstId === null) firstId = m.id;
    if (m.isStreaming) running = true;
    if (m.model) model = m.model;

    switch (m.role) {
      case 'assistant':
        parts.push({ type: 'text', text: m.content });
        break;

      case 'tool':
        parts.push({
          type: 'tool-call',
          toolCallId: m.id,
          toolName: m.toolName || 'tool',
          argsText: m.toolArgs ?? '',
          result: redactSecrets(m.content),
          isError: m.isError === true,
        });
        break;

      case 'log': {
        // Coalesce a run of log lines into the part we are already building,
        // rather than emitting one card per line.
        const prev = parts[parts.length - 1] as { type?: string; toolName?: string; result?: string; isError?: boolean } | undefined;
        const line = redactSecrets(m.content);
        if (prev?.type === 'tool-call' && prev.toolName === WORKER_LOG_TOOL) {
          prev.result = `${prev.result}\n${line}`;
          prev.isError = prev.isError || m.logLevel === 'error';
        } else {
          parts.push({
            type: 'tool-call',
            toolCallId: m.id,
            toolName: WORKER_LOG_TOOL,
            argsText: '',
            result: line,
            isError: m.logLevel === 'error',
          });
        }
        break;
      }

      case 'system':
        parts.push({
          type: 'tool-call',
          toolCallId: m.id,
          toolName: SYSTEM_NOTE_TOOL,
          argsText: '',
          result: redactSecrets(m.content),
          isError: m.isError === true,
        });
        break;
    }
  }

  flush();
  return out;
}
