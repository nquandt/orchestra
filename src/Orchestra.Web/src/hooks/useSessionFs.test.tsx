import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { useSessionFs } from './useSessionFs';
import * as api from '../services/api';

/**
 * The correlation half of the file explorer.
 *
 * Worth testing directly because its failure modes are all silent: an unmatched
 * reply, a reply that arrives after a timeout, or a request whose promise never
 * settles all present identically to the user as a spinner that never stops.
 */
vi.mock('../services/api', async (importOriginal) => ({
  ...(await importOriginal<typeof api>()),
  requestSessionFs: vi.fn(),
}));

const requestSessionFs = vi.mocked(api.requestSessionFs);

beforeEach(() => {
  vi.useFakeTimers();
  requestSessionFs.mockReset();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('useSessionFs', () => {
  test('resolves a request when the matching fs_result arrives', async () => {
    requestSessionFs.mockResolvedValue({ requestId: 'req-1', op: 'fs_list' });
    const { result } = renderHook(() => useSessionFs('sess-1'));

    let pending!: Promise<api.FsResult>;
    await act(async () => {
      pending = result.current.request('fs_list', { path: '' });
    });

    act(() => {
      result.current.deliver({
        type: 'fs_result',
        requestId: 'req-1',
        op: 'fs_list',
        ok: true,
        entries: [{ path: 'a.ts', name: 'a.ts', type: 'file' }],
      });
    });

    // Awaited directly rather than through `waitFor`, which polls using the very
    // timers this suite fakes and would hang until the test timeout.
    const resolved = await pending;
    expect(resolved.ok).toBe(true);
    expect((resolved as Extract<api.FsResult, { op: 'fs_list'; ok: true }>).entries).toHaveLength(1);
  });

  test('ignores a reply whose requestId does not match', async () => {
    requestSessionFs.mockResolvedValue({ requestId: 'req-1', op: 'fs_read' });
    const { result } = renderHook(() => useSessionFs('sess-1'));

    let settled = false;
    await act(async () => {
      void result.current
        .request('fs_read', { path: 'a.ts' })
        .then(() => { settled = true; })
        .catch(() => { settled = true; });
    });

    // A reply for somebody else's request — another browser tab watching the
    // same session — must not resolve this one.
    act(() => {
      result.current.deliver({ type: 'fs_result', requestId: 'someone-else', ok: true });
    });

    expect(settled).toBe(false);
  });

  test('rejects an error result with the sandbox message', async () => {
    requestSessionFs.mockResolvedValue({ requestId: 'req-2', op: 'fs_read' });
    const { result } = renderHook(() => useSessionFs('sess-1'));

    let pending!: Promise<api.FsResult>;
    await act(async () => {
      pending = result.current.request('fs_read', { path: '../escape' });
    });

    act(() => {
      result.current.deliver({
        type: 'fs_result',
        requestId: 'req-2',
        ok: false,
        error: 'path escapes the workspace root',
      });
    });

    await expect(pending).rejects.toThrow('escapes the workspace root');
  });

  test('rejects rather than hanging when the sandbox never answers', async () => {
    requestSessionFs.mockResolvedValue({ requestId: 'req-3', op: 'fs_list' });
    const { result } = renderHook(() => useSessionFs('sess-1'));

    let error: Error | null = null;
    await act(async () => {
      void result.current.request('fs_list').catch((e: Error) => {
        error = e;
      });
    });

    await act(async () => {
      vi.advanceTimersByTime(21_000);
    });

    expect(error).not.toBeNull();
    expect(error!.message).toContain('did not answer in time');
  });

  test('collects fs_changes summaries and dedupes redelivery', () => {
    const { result } = renderHook(() => useSessionFs('sess-1'));

    const summary = {
      type: 'fs_changes',
      files: [{ path: 'a.ts', status: 'M', insertions: 2, deletions: 1 }],
      diff: 'diff --git a/a.ts b/a.ts',
      truncated: false,
      at: 1_700_000_000,
      reason: 'agent_end',
    };

    act(() => result.current.deliver(summary));
    expect(result.current.changes).toHaveLength(1);

    // A stream reconnect can replay a frame already seen; the turn must not
    // appear twice in the history.
    act(() => result.current.deliver({ ...summary }));
    expect(result.current.changes).toHaveLength(1);

    act(() => result.current.deliver({ ...summary, at: 1_700_000_001 }));
    expect(result.current.changes).toHaveLength(2);
  });

  test('resolves a reply whose top-level type was stripped en route', async () => {
    // The exact shape that shipped broken: the SSE writer skips stamping the
    // event type when the payload already contains `"type":` anywhere, and every
    // fs_list entry carries its own. The reply arrived with no outer type, was
    // not recognised, and the request hung for the full timeout with the answer
    // already in hand.
    requestSessionFs.mockResolvedValue({ requestId: 'req-9', op: 'fs_list' });
    const { result } = renderHook(() => useSessionFs('sess-1'));

    let pending!: Promise<api.FsResult>;
    await act(async () => {
      pending = result.current.request('fs_list', { path: '' });
    });

    act(() => {
      result.current.deliver({
        // NOTE: no top-level `type` — this is the bug being pinned.
        requestId: 'req-9',
        op: 'fs_list',
        ok: true,
        entries: [
          { path: 'src', name: 'src', type: 'dir' },
          { path: 'src/a.ts', name: 'a.ts', type: 'file' },
        ],
      });
    });

    const resolved = await pending;
    expect(resolved.ok).toBe(true);
  });

  test('ignores unrelated events on the shared stream', () => {
    const { result } = renderHook(() => useSessionFs('sess-1'));
    act(() => result.current.deliver({ type: 'message_end', message: { role: 'assistant' } }));
    expect(result.current.changes).toHaveLength(0);
    expect(result.current.busy).toBe(false);
  });
});
