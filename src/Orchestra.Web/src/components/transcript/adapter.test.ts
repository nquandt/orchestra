import { describe, expect, it } from 'vitest';
import type { TranscriptMessage } from '@orchestra/agent-client/remote';
import { SYSTEM_NOTE_TOOL, toThreadMessages, WORKER_LOG_TOOL } from './adapter';

const msg = (m: Partial<TranscriptMessage> & { id: string; role: TranscriptMessage['role'] }): TranscriptMessage => ({
  content: '',
  timestamp: 0,
  ...m,
});

/** The tool-call parts the adapter emits, narrowed for assertions. */
type ToolPart = { type: 'tool-call'; toolName: string; result?: unknown; isError?: boolean; argsText?: string };
const parts = (m: { content: unknown }) => m.content as ({ type: string } & Partial<ToolPart> & { text?: string })[];

describe('toThreadMessages', () => {
  it('renders nothing for an empty transcript', () => {
    expect(toThreadMessages([], { showLogs: true })).toEqual([]);
  });

  it('keeps a lone system note visible', () => {
    // Regression: the very first thing a freshly attached session shows is a
    // single system/log line ("Attached to session … transcript rehydrated").
    // If the adapter drops it, the session page looks broken on open — which is
    // exactly how this was found.
    const out = toThreadMessages([msg({ id: 'a', role: 'system', content: 'Attached' })], {
      showLogs: true,
    });
    expect(out).toHaveLength(1);
    expect(out[0].role).toBe('assistant');
    expect(parts(out[0])[0]).toMatchObject({ type: 'tool-call', toolName: SYSTEM_NOTE_TOOL });
  });

  it('groups an agent turn into one assistant message with ordered parts', () => {
    const out = toThreadMessages(
      [
        msg({ id: '1', role: 'user', content: 'hello' }),
        msg({ id: '2', role: 'assistant', content: 'thinking' }),
        msg({ id: '3', role: 'tool', toolName: 'read_file', content: 'contents' }),
        msg({ id: '4', role: 'assistant', content: 'done' }),
      ],
      { showLogs: true },
    );
    expect(out.map((m) => m.role)).toEqual(['user', 'assistant']);
    expect(parts(out[1]).map((p) => p.type)).toEqual(['text', 'tool-call', 'text']);
    // Order is the point: the tool call sits between the two pieces of text,
    // where it actually happened.
    expect(parts(out[1])[1]).toMatchObject({ toolName: 'read_file' });
  });

  it('starts a new assistant message after each user message', () => {
    const out = toThreadMessages(
      [
        msg({ id: '1', role: 'user', content: 'a' }),
        msg({ id: '2', role: 'assistant', content: 'b' }),
        msg({ id: '3', role: 'user', content: 'c' }),
        msg({ id: '4', role: 'assistant', content: 'd' }),
      ],
      { showLogs: true },
    );
    expect(out.map((m) => m.role)).toEqual(['user', 'assistant', 'user', 'assistant']);
  });

  describe('WQ-03: worker logs', () => {
    it('keeps logs in position rather than collecting them at the end', () => {
      const out = toThreadMessages(
        [
          msg({ id: '1', role: 'assistant', content: 'before' }),
          msg({ id: '2', role: 'log', content: 'stdout line' }),
          msg({ id: '3', role: 'assistant', content: 'after' }),
        ],
        { showLogs: true },
      );
      const kinds = parts(out[0]).map((p) => (p.type === 'text' ? 'text' : p.toolName));
      expect(kinds).toEqual(['text', WORKER_LOG_TOOL, 'text']);
    });

    it('coalesces a consecutive run of log lines into one part', () => {
      const out = toThreadMessages(
        [
          msg({ id: '1', role: 'log', content: 'one' }),
          msg({ id: '2', role: 'log', content: 'two' }),
          msg({ id: '3', role: 'log', content: 'three' }),
        ],
        { showLogs: true },
      );
      const p = parts(out[0]);
      expect(p).toHaveLength(1);
      expect(p[0].result).toBe('one\ntwo\nthree');
    });

    it('marks a coalesced run as an error if any line in it was an error', () => {
      const out = toThreadMessages(
        [
          msg({ id: '1', role: 'log', content: 'fine' }),
          msg({ id: '2', role: 'log', content: 'boom', logLevel: 'error' }),
        ],
        { showLogs: true },
      );
      expect(parts(out[0])[0].isError).toBe(true);
    });

    it('drops logs entirely when the toggle is off', () => {
      const out = toThreadMessages(
        [
          msg({ id: '1', role: 'assistant', content: 'hi' }),
          msg({ id: '2', role: 'log', content: 'noise' }),
        ],
        { showLogs: false },
      );
      expect(parts(out[0]).map((p) => p.type)).toEqual(['text']);
    });
  });

  it('redacts credentials from tool output and logs', () => {
    const out = toThreadMessages(
      [
        msg({ id: '1', role: 'log', content: 'cloning https://x-access-token:ghs_secret@github.com/o/r' }),
        msg({ id: '2', role: 'tool', toolName: 'bash', content: 'token github_pat_11ABCDEF_xyz' }),
      ],
      { showLogs: true },
    );
    const p = parts(out[0]);
    expect(String(p[0].result)).toContain('[REDACTED]');
    expect(String(p[0].result)).not.toContain('ghs_secret');
    expect(String(p[1].result)).toContain('github_pat_[REDACTED]');
  });

  it('marks the turn running while a message is streaming', () => {
    const out = toThreadMessages(
      [msg({ id: '1', role: 'assistant', content: 'partial', isStreaming: true })],
      { showLogs: true },
    );
    expect(out[0].status).toMatchObject({ type: 'running' });
  });

  it('carries the origin of a user message so multi-client sessions stay legible', () => {
    const out = toThreadMessages([msg({ id: '1', role: 'user', content: 'hi', origin: 'tui' })], {
      showLogs: true,
    });
    expect(out[0].metadata?.custom?.origin).toBe('tui');
  });

  it('gives every message a stable, unique id', () => {
    const out = toThreadMessages(
      [
        msg({ id: 'u1', role: 'user', content: 'a' }),
        msg({ id: 'a1', role: 'assistant', content: 'b' }),
        msg({ id: 'a2', role: 'assistant', content: 'c' }),
      ],
      { showLogs: true },
    );
    const ids = out.map((m) => m.id);
    expect(ids).toEqual(['u1', 'a1']);
    expect(new Set(ids).size).toBe(ids.length);
  });
});
