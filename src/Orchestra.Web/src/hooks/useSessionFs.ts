import { useCallback, useEffect, useRef, useState } from 'react';
import { requestSessionFs, type FsChanges, type FsOp, type FsResult } from '../services/api';

/**
 * Request/response over a one-way event stream.
 *
 * There is no HTTP round trip to the sandbox — an ACA sandbox has no inbound
 * ingress — so a filesystem question is posted to the API, forwarded to the
 * worker over Service Bus, and answered as an `fs_result` event on the session's
 * SSE stream. This hook is the client half of that correlation: it keeps a map
 * of outstanding requestIds to promise resolvers, and `deliver` is fed every raw
 * frame from the session's stream.
 *
 * The correlation lives here rather than in the API on purpose. Awaiting the
 * reply server-side would mean parking the request on whichever API instance
 * received it, which breaks the moment the deployment runs more than one — a
 * failure that would appear only under load and only intermittently.
 *
 * **Timeouts are load-bearing.** A sandbox can die between the POST and the
 * reply, and a stream can drop and resubscribe past the frame. Either way the
 * answer never arrives, and without a timeout the caller waits forever behind a
 * spinner with nothing to explain it.
 */
const REQUEST_TIMEOUT_MS = 20_000;

interface Pending {
  resolve: (result: FsResult) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

export interface SessionFs {
  /** Ask the sandbox something. Rejects on timeout, transport failure, or an error result. */
  request: (op: FsOp, opts?: { path?: string; depth?: number }) => Promise<FsResult>;
  /** Feed every raw frame from the session stream in here. */
  deliver: (record: Record<string, unknown>) => void;
  /** Per-turn change summaries seen so far, oldest first. Replayed history included. */
  changes: FsChanges[];
  /** True while at least one request is outstanding. */
  busy: boolean;
}

export function useSessionFs(sessionId: string): SessionFs {
  const pending = useRef(new Map<string, Pending>());
  const [busy, setBusy] = useState(false);
  const [changes, setChanges] = useState<FsChanges[]>([]);

  const settle = useCallback((requestId: string, apply: (p: Pending) => void) => {
    const entry = pending.current.get(requestId);
    if (!entry) return; // A late reply to a request we already timed out. Ignore it.
    clearTimeout(entry.timer);
    pending.current.delete(requestId);
    setBusy(pending.current.size > 0);
    apply(entry);
  }, []);

  const deliver = useCallback(
    (record: Record<string, unknown>) => {
      const type = String(record.type ?? record.eventType ?? '');

      // A reply is identified by shape as well as by name. The SSE writer only
      // stamps the event type onto a payload that does not already contain the
      // substring `"type":`, and an fs_list result contains one per directory
      // entry — so the outer type went missing and every reply was silently
      // dropped here while the data sat in the frame. The worker now names the
      // type explicitly; this second check means a payload that loses its type
      // again still resolves its request instead of hanging for 20 seconds.
      const looksLikeReply =
        typeof record.requestId === 'string' && typeof record.ok === 'boolean';

      if (type === 'fs_changes') {
        const summary: FsChanges = {
          files: Array.isArray(record.files) ? (record.files as FsChanges['files']) : [],
          diff: String(record.diff ?? ''),
          truncated: Boolean(record.truncated),
          at: Number(record.at ?? Date.now()),
          reason: String(record.reason ?? ''),
        };
        // The event log is replayed on attach and the live stream resumes from
        // `since`, but a reconnect can still redeliver a frame. Dedupe on the
        // turn timestamp so a reconnect does not double every turn's summary.
        setChanges((prev) => (prev.some((c) => c.at === summary.at) ? prev : [...prev, summary]));
        return;
      }

      if (type !== 'fs_result' && !looksLikeReply) return;
      const requestId = String(record.requestId ?? '');
      if (!requestId) return;

      settle(requestId, (p) => {
        if (record.ok === false) {
          p.reject(new Error(String(record.error ?? 'The sandbox could not answer that request.')));
        } else {
          p.resolve(record as unknown as FsResult);
        }
      });
    },
    [settle],
  );

  const request = useCallback(
    async (op: FsOp, opts?: { path?: string; depth?: number }): Promise<FsResult> => {
      const { requestId } = await requestSessionFs(sessionId, op, opts);
      return new Promise<FsResult>((resolve, reject) => {
        const timer = setTimeout(() => {
          settle(requestId, (p) =>
            p.reject(
              new Error(
                'The sandbox did not answer in time. It may have shut down, or the event stream may have dropped.',
              ),
            ),
          );
        }, REQUEST_TIMEOUT_MS);
        pending.current.set(requestId, { resolve, reject, timer });
        setBusy(true);
      });
    },
    [sessionId, settle],
  );

  // Unmounting with requests in flight must not leave timers running against a
  // dead component, and a caller awaiting one deserves a reason rather than a
  // promise that never settles.
  useEffect(() => {
    const inflight = pending.current;
    return () => {
      for (const [, p] of inflight) {
        clearTimeout(p.timer);
        p.reject(new Error('The file explorer was closed before the sandbox answered.'));
      }
      inflight.clear();
    };
  }, []);

  // No reset-on-sessionId effect: the route keys `SessionView` by session id, so
  // switching sessions unmounts this hook entirely rather than reusing it with
  // another sandbox's state.

  return { request, deliver, changes, busy };
}
