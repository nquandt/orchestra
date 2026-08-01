import type { TranscriptMessage } from '@orchestra/agent-client/remote';

/**
 * Part names that are not really tools — they are Orchestra transcript roles
 * carried through the same collapsible part shape, which is the one presentation
 * that can hold a name, a body, an error flag and a collapsed state.
 *
 * The `__orchestra` prefix cannot collide with a real tool: agent tools are named
 * from the harness's tool registry and none of them start with an underscore.
 */
export const WORKER_LOG_TOOL = '__orchestra_worker_log';
export const SYSTEM_NOTE_TOOL = '__orchestra_system';

/**
 * A rendered part of one turn.
 *
 * This intentionally mirrors assistant-ui's `text` / `tool-call` message-part
 * model even though the runtime is no longer assistant-ui (see `Thread.tsx` for
 * why it is not). Keeping the shape means the conversion below is still the only
 * thing that would need to change if a fixed release ever makes the library
 * worth revisiting.
 */
export type ThreadPart =
  | { type: 'text'; text: string }
  | {
      type: 'tool-call';
      toolCallId: string;
      toolName: string;
      argsText: string;
      result: string;
      isError: boolean;
    };

/** One turn: a user message, or an assistant turn with ordered parts. */
export interface UiMessage {
  id: string;
  role: 'user' | 'assistant';
  parts: ThreadPart[];
  isStreaming: boolean;
  model?: string;
  /** Which client sent a user follow-up ("web", "tui"). */
  origin?: string;
}

/** Strips credentials that can appear in worker stdout and tool output. */
export function redactSecrets(text: string): string {
  return text
    .replace(/github_pat_[A-Za-z0-9_]+/g, 'github_pat_[REDACTED]')
    .replace(/ghp_[A-Za-z0-9]+/g, 'ghp_[REDACTED]')
    .replace(/https:\/\/x-access-token:[^@\s/]+@/gi, 'https://x-access-token:[REDACTED]@')
    .replace(/https:\/\/pat:[^@\s/]+@/gi, 'https://pat:[REDACTED]@');
}

/**
 * Orchestra's flat transcript → grouped turns.
 *
 * ## Why grouping
 *
 * `TranscriptMessage` is a log: an agent turn arrives as an assistant message,
 * then a tool message, then more assistant text, then worker log lines, all as
 * siblings. Rendered one row per entry that reads as a dozen speakers taking
 * turns, which is what the old feed looked like.
 *
 * A turn is one message with ordered *parts*, which is both how a chat surface
 * reads and what actually happened: the agent said something, called a tool, and
 * said something else, in one turn. So a user message starts a new user message,
 * and every non-user message after it accumulates into a single assistant turn.
 *
 * ## WQ-03: where worker logs go
 *
 * **They stay in the thread, in position.** This is the decision the redesign
 * turns on, and it went this way because the ordering *is* the information. When
 * an agent is stuck, what you need is which log lines fell between which tool
 * call and which piece of assistant text. A drawer keeps every line and throws
 * that away — a tidier UI and a worse debugger.
 *
 * What was wrong with the old treatment was the weight, not the position: stdout
 * was rendered at the same visual level as the agent's own words. Here a log run
 * becomes one collapsed row saying how many lines it holds, so it costs a row
 * rather than a screen, and the existing "Worker logs" toggle still removes them
 * entirely.
 *
 * Consecutive log lines coalesce into one part for the same reason: 200 collapsed
 * cards would be no better than 200 lines.
 */
export function toThreadMessages(
  messages: TranscriptMessage[],
  opts: { showLogs: boolean },
): UiMessage[] {
  const source = opts.showLogs ? messages : messages.filter((m) => m.role !== 'log');
  const out: UiMessage[] = [];

  let current: UiMessage | null = null;

  for (const m of source) {
    if (m.role === 'user') {
      current = null;
      out.push({
        id: m.id,
        role: 'user',
        parts: [{ type: 'text', text: m.content }],
        isStreaming: false,
        origin: m.origin,
      });
      continue;
    }

    if (!current) {
      current = { id: m.id, role: 'assistant', parts: [], isStreaming: false };
      out.push(current);
    }
    if (m.isStreaming) current.isStreaming = true;
    if (m.model) current.model = m.model;

    switch (m.role) {
      case 'assistant':
        current.parts.push({ type: 'text', text: m.content });
        break;

      case 'tool':
        current.parts.push({
          type: 'tool-call',
          toolCallId: m.id,
          toolName: m.toolName || 'tool',
          argsText: m.toolArgs ?? '',
          result: redactSecrets(m.content),
          isError: m.isError === true,
        });
        break;

      case 'log': {
        // Coalesce a run of log lines into the part already being built rather
        // than emitting one card per line.
        const prev = current.parts[current.parts.length - 1];
        const line = redactSecrets(m.content);
        if (prev && prev.type === 'tool-call' && prev.toolName === WORKER_LOG_TOOL) {
          prev.result = `${prev.result}\n${line}`;
          prev.isError = prev.isError || m.logLevel === 'error';
        } else {
          current.parts.push({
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
        current.parts.push({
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

  // An assistant turn that produced no parts at all would render as a bare avatar.
  return out.filter((t) => t.parts.length > 0);
}
