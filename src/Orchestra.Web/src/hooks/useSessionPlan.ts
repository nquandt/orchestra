import { useCallback, useRef, useState } from 'react';

export interface PlanEntry {
  content: string;
  priority: 'high' | 'medium' | 'low';
  status: 'pending' | 'in_progress' | 'completed';
}

export interface SessionPlan {
  /** The current plan, or null if the agent has not published one. */
  entries: PlanEntry[] | null;
  /** Feed every raw frame from the session stream in here. */
  deliver: (record: Record<string, unknown>) => void;
  /** True when the plan changed while the Plan tab was not the selected one. */
  unseen: boolean;
  /** Call when the user looks at the plan. */
  markSeen: () => void;
  /** The mode the agent is in, as last reported by the transcript. */
  mode: string | null;
}

/**
 * The plan panel's state, modeled directly on `useSessionFs`.
 *
 * **Replace-on-update panel state, not append-only transcript state.** Every
 * `harness.plan` carries the complete entry list and supersedes the last one
 * entirely — that is ACP's rule for its clients, and following it means a client
 * that joins late or replays from the event log converges on the same plan without
 * needing to have seen every intermediate event. It also means this must not go
 * through `reduceHarnessEvent`: reducing it would append one message per revision
 * and leave the reader scrolling to find which one is current.
 *
 * So it is consumed from the raw event stream via `onRawEvent`, the same
 * push-not-poll split the transcript already uses for `fs_changes`.
 */
export function useSessionPlan(): SessionPlan {
  const [entries, setEntries] = useState<PlanEntry[] | null>(null);
  const [mode, setMode] = useState<string | null>(null);
  const [unseen, setUnseen] = useState(false);
  // Replay delivers the whole history on attach, so the badge must not light up for
  // plans that were already published before this browser ever connected.
  const replaying = useRef(true);

  const deliver = useCallback((record: Record<string, unknown>) => {
    const type = String(record.type ?? record.eventType ?? '');

    if (type === 'harness.mode_changed') {
      const next = record.mode;
      if (typeof next === 'string') setMode(next);
      return;
    }

    if (type !== 'harness.plan') return;
    if (!Array.isArray(record.entries)) return;

    const next = (record.entries as unknown[]).filter(
      (e): e is PlanEntry => Boolean(e) && typeof (e as PlanEntry).content === 'string',
    );
    setEntries(next);
    if (!replaying.current) setUnseen(true);
  }, []);

  const markSeen = useCallback(() => setUnseen(false), []);

  // Replay is a synchronous burst at attach; anything after the current task queue
  // drains is live. Cheaper and more honest than threading a "this frame is replayed"
  // flag through the whole stream just for a notification dot.
  if (replaying.current) {
    queueMicrotask(() => {
      replaying.current = false;
    });
  }

  return { entries, deliver, unseen, markSeen, mode };
}
