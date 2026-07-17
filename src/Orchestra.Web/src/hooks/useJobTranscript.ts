import { useEffect, useRef, useState } from 'react';
import {
  createEmptyTranscript,
  reduceHarnessEvent,
  mapJobEventToHarnessEvent,
  describeJobLifecycleEvent,
  type TranscriptState,
} from '@orchestra/agent-client/remote';
import { fetchJobEventLog, subscribeToEvents } from '../services/api';

type RawEvent = Record<string, unknown>;

/** Stable key for deduping replayed SB / SSE events that share content but have different DB ids. */
function eventFingerprint(evt: RawEvent): string | null {
  const t = String(evt.type ?? evt.eventType ?? '');
  switch (t) {
    case 'git.branch-pushed':
      return `git.branch-pushed:${evt.branch}:${evt.commitSha}`;
    case 'git.no-changes':
      return `git.no-changes:${evt.branch}:${evt.reason}`;
    case 'message_end': {
      const message = evt.message as { role?: string; content?: Array<{ type?: string; text?: string }> } | undefined;
      if (message?.role !== 'assistant') return null;
      const text = (message.content ?? [])
        .filter((c) => c.type === 'text')
        .map((c) => c.text || '')
        .join('');
      return `message_end:assistant:${text}`;
    }
    default:
      return null;
  }
}

/**
 * Job transcript via the shared @orchestra/agent-client event pipeline —
 * the same mapping + reducer + late-delta handling RemoteSession uses for
 * sessions (agent-clients.md: JobView reducer migration). Rehydrates from
 * the persisted event log, then live-tails SSE with ?since=.
 *
 * Job-only extras handled here, not in the reducer:
 * - agent_log → worker log lines (level-aware)
 * - extension_ui_request → surfaced via onHitl (legacy HITL dialogs)
 * - optimistic local user messages deduped against the worker echo
 */
export function useJobTranscript(jobId: string, onHitl?: (evt: RawEvent) => void) {
  const [transcript, setTranscript] = useState<TranscriptState>(createEmptyTranscript);
  const stateRef = useRef<TranscriptState>(transcript);
  const seenIds = useRef(new Set<string>());
  const seenFingerprints = useRef(new Set<string>());
  const completedTurns = useRef(new Set<number>());
  const logCounter = useRef(0);
  const onHitlRef = useRef(onHitl);
  useEffect(() => {
    onHitlRef.current = onHitl;
  }, [onHitl]);

  const pushLog = (content: string, logLevel: 'info' | 'error' = 'info') => {
    stateRef.current = {
      ...stateRef.current,
      messages: [
        ...stateRef.current.messages,
        { id: `job-log-${logCounter.current++}`, role: 'log' as const, content, timestamp: Date.now(), logLevel },
      ],
    };
  };

  const applyEventRecord = (evt: RawEvent, opts: { rehydrating: boolean }): void => {
    const t = String(evt.type ?? evt.eventType ?? '');
    if (!t || ['job.created', 'stream_end'].includes(t)) return;

    if (t === 'extension_ui_request') {
      const req = evt as { method?: string; request?: { type?: string } };
      const method = req.method || req.request?.type;
      if (['confirm', 'select', 'input', 'editor'].includes(String(method))) onHitlRef.current?.(evt);
      return;
    }

    if (t === 'agent_log') {
      const text = String(evt.message ?? '');
      if (!text || text.includes('→ emit:')) return;
      pushLog(text, evt.level === 'error' ? 'error' : 'info');
      return;
    }

    if (t === 'pipeline.step.output') return;

    if (t === 'pipeline.step.start') {
      const stepId = String(evt.stepId ?? 'step');
      pushLog(`▶ validate: ${stepId}`, 'info');
      return;
    }

    if (t === 'pipeline.step.end') {
      const stepId = String(evt.stepId ?? 'step');
      const ok = evt.success !== false;
      pushLog(`${ok ? '✓' : '✗'} validate: ${stepId}`, ok ? 'info' : 'error');
      return;
    }

    if (t === 'pipeline.run.start') {
      pushLog('▶ pipeline validate (startup)', 'info');
      return;
    }

    if (t === 'pipeline.run.end') {
      const ok = evt.success !== false;
      pushLog(`${ok ? '✓' : '✗'} pipeline validate`, ok ? 'info' : 'error');
      return;
    }

    if (t === 'sandbox.created' || t === 'job.running') {
      if (opts.rehydrating) {
        const line = describeJobLifecycleEvent(evt);
        if (line) pushLog(line, 'info');
      }
      return;
    }

    const harnessEvent = mapJobEventToHarnessEvent(evt);
    if (harnessEvent) {
      // Same late-delta protection as RemoteSession: SB→SQL doesn't guarantee
      // ordering, so message_update can arrive after its message_end.
      if (harnessEvent.type === 'message_end') {
        completedTurns.current.add(harnessEvent.turnId);
      } else if (
        harnessEvent.type === 'tool_execution_start' ||
        harnessEvent.type === 'turn_start' ||
        harnessEvent.type === 'user.message'
      ) {
        completedTurns.current.clear();
      } else if (harnessEvent.type === 'message_update' && completedTurns.current.has(harnessEvent.turnId)) {
        return;
      }
      // Dedupe echoed user.message (optimistic UI + worker replay).
      if (harnessEvent.type === 'user.message') {
        const last = [...stateRef.current.messages].reverse().find((m) => m.role === 'user');
        if (last && last.content === harnessEvent.content) return;
      }
      stateRef.current = reduceHarnessEvent(stateRef.current, harnessEvent);
      return;
    }

    const line = describeJobLifecycleEvent(evt);
    if (line) pushLog(line, 'info');
  };

  const addEvent = (evt: RawEvent, sseId: string | undefined, opts: { rehydrating: boolean }): void => {
    if (sseId) {
      if (seenIds.current.has(sseId)) return;
      seenIds.current.add(sseId);
    }
    const fp = eventFingerprint(evt);
    if (fp) {
      if (seenFingerprints.current.has(fp)) return;
      seenFingerprints.current.add(fp);
    }
    applyEventRecord(evt, opts);
  };

  /** Optimistically render a user message the moment it's sent. */
  const addLocalUserMessage = (text: string): void => {
    applyEventRecord({ type: 'user.message', content: text, timestamp: Date.now() }, { rehydrating: false });
    setTranscript(stateRef.current);
  };

  useEffect(() => {
    let cancelled = false;
    let closeSse: (() => void) | undefined;
    stateRef.current = createEmptyTranscript();
    seenIds.current.clear();
    seenFingerprints.current.clear();
    completedTurns.current.clear();
    setTranscript(stateRef.current);

    fetchJobEventLog(jobId).then((historyItems) => {
      if (cancelled) return;
      for (const item of historyItems) {
        try {
          const evt = JSON.parse(item.data) as RawEvent;
          if (!evt.type) evt.type = item.eventType;
          addEvent(evt, item.id, { rehydrating: true });
        } catch { /* skip malformed rows */ }
      }
      setTranscript(stateRef.current);

      const lastId = historyItems.at(-1)?.id;
      subscribeToEvents(
        jobId,
        (data: unknown) => {
          if (cancelled) return;
          const evt = data as RawEvent & { _sseId?: string };
          addEvent(evt, evt._sseId, { rehydrating: false });
          setTranscript(stateRef.current);
        },
        lastId ? `?since=${lastId}` : undefined,
      ).then((unsub) => {
        if (cancelled) unsub();
        else closeSse = unsub;
      });
    });

    return () => {
      cancelled = true;
      closeSse?.();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [jobId]);

  return { transcript, addLocalUserMessage };
}
