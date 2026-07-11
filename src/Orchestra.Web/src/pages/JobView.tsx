import { useState, useEffect, useRef, useMemo } from 'react';
import { fetchJob, cancelJob, archiveJob, subscribeToEvents, sendHitlResponse, fetchEvents, followUpJob, steerJob, createJobPr, type Job } from '../services/api';

const INPUT_ACCEPTING_STATUSES = new Set(['Running', 'Paused', 'WaitingHuman']);

// ── Types ─────────────────────────────────────────────────────────────────────

interface ChatMessage {
  id: string;
  role: 'user' | 'assistant' | 'tool' | 'system' | 'log';
  content: string;
  timestamp: number;
  model?: string;
  toolName?: string;
  toolArgs?: string;
  isStreaming?: boolean;
  logLevel?: 'info' | 'error';
}

function sandboxPortalUrl(containerId: string): string | null {
  const sub = import.meta.env.VITE_ACA_SUBSCRIPTION_ID;
  const rg = import.meta.env.VITE_ACA_RESOURCE_GROUP;
  const group = import.meta.env.VITE_ACA_SANDBOX_GROUP;
  if (!sub || !rg || !group) return null;
  return `https://sandboxes.azure.com/sandbox-groups/${sub}/${rg}/${group}/sandboxes/${containerId}`;
}

// Raw pi SDK event — we only care about the shape we use
type RpcEvent = Record<string, any>;

function redactSecrets(text: string): string {
  return text
    .replace(/github_pat_[A-Za-z0-9_]+/g, 'github_pat_[REDACTED]')
    .replace(/ghp_[A-Za-z0-9]+/g, 'ghp_[REDACTED]')
    .replace(/https:\/\/x-access-token:[^@\s/]+@/gi, 'https://x-access-token:[REDACTED]@')
    .replace(/https:\/\/pat:[^@\s/]+@/gi, 'https://pat:[REDACTED]@');
}

const NEEDS_HUMAN_RE = /\[\[\[ORCHESTRA:NEEDS_HUMAN(?::[^\]]*)?\]\]\]/g;

function stripNeedsHumanToken(text: string): string {
  return text.replace(NEEDS_HUMAN_RE, '').trim();
}

/** Stable key for deduping replayed SB / SSE events that share content but have different DB ids. */
function eventFingerprint(evt: RpcEvent): string | null {
  // Some backends may return eventType instead of type
  const t = evt.type ?? evt.eventType;
  switch (t) {
    case 'git.branch-pushed':
      return `git.branch-pushed:${evt.branch}:${evt.commitSha}`;
    case 'git.no-changes':
      return `git.no-changes:${evt.branch}:${evt.reason}`;
    case 'message_end': {
      if (evt.message?.role !== 'assistant') return null;
      const text = (evt.message.content ?? [])
        .filter((c: { type?: string }) => c.type === 'text')
        .map((c: { text?: string }) => c.text || '')
        .join('');
      return `message_end:assistant:${text}`;
    }
    case 'assistant_message':
      return `assistant_message:${evt.content}`;
    default:
      return null;
  }
}

// ── Event → Turn assembler ────────────────────────────────────────────────────
// Converts an ordered list of raw pi SDK events into display messages.
// Handles both replayed history and live incremental events.

function assembleMessages(events: RpcEvent[], idBase: number): ChatMessage[] {
  const msgs: ChatMessage[] = [];
  let msgIdCounter = idBase;
  const nextId = () => `msg-${msgIdCounter++}`;

  // Accumulate assistant text across message_update events within one turn
  let assistantBuf = '';
  let assistantModel = '';
  let assistantId: string | null = null;
  let assistantTs = Date.now();

  // Track in-flight tools by pi toolCallId (parallel tool calls)
  const toolsByCallId = new Map<string, string>();

  const flushAssistant = (streaming = false) => {
    if (assistantBuf || assistantId) {
      if (assistantId) {
        // Update in-place
        const existing = msgs.find(m => m.id === assistantId);
        if (existing) {
          existing.content = stripNeedsHumanToken(assistantBuf);
          existing.model = assistantModel;
          existing.isStreaming = streaming;
        }
      } else if (assistantBuf) {
        assistantId = nextId();
        msgs.push({
          id: assistantId,
          role: 'assistant',
          content: stripNeedsHumanToken(assistantBuf),
          model: assistantModel,
          timestamp: assistantTs,
          isStreaming: streaming,
        });
      }
    }
    if (!streaming) {
      assistantBuf = '';
      assistantModel = '';
      assistantId = null;
    }
  };

  for (const evt of events) {
    const t = evt.type ?? evt.eventType;
    switch (t) {

      case 'turn_start':
        flushAssistant(false);
        msgs.push({
          id: nextId(),
          role: 'system',
          content: `▶ Turn ${evt.turnId ?? '?'} started`,
          timestamp: evt.timestamp || Date.now(),
        });
        break;

      case 'turn_end':
        flushAssistant(false);
        msgs.push({
          id: nextId(),
          role: 'system',
          content: `■ Turn ${evt.turnId ?? '?'} completed`,
          timestamp: evt.timestamp || Date.now(),
        });
        break;

      case 'worker.started':
        msgs.push({
          id: nextId(),
          role: 'log',
          content: `Worker started · model ${evt.model ?? 'unknown'}`,
          timestamp: evt.timestamp || Date.now(),
        });
        break;

      case 'worker.completed':
        msgs.push({
          id: nextId(),
          role: 'log',
          content: 'Worker finished',
          timestamp: evt.timestamp || Date.now(),
        });
        break;

      case 'worker.error':
        msgs.push({
          id: nextId(),
          role: 'log',
          content: `Worker error: ${evt.error || 'unknown'}`,
          timestamp: evt.timestamp || Date.now(),
          logLevel: 'error',
        });
        break;

      case 'user.message':
        msgs.push({
          id: nextId(),
          role: 'user',
          content: evt.content || '',
          timestamp: evt.timestamp || Date.now(),
        });
        break;

      case 'assistant_message':
        // Coarse-grained: full assistant message buffered by worker
        msgs.push({
          id: nextId(),
          role: 'assistant',
          content: evt.content || '',
          model: evt.model || '',
          timestamp: evt.timestamp || Date.now(),
          isStreaming: false,
        });
        break;

      case 'tool_call':
        // Coarse-grained: complete tool call + result
        msgs.push({
          id: nextId(),
          role: 'tool',
          content: evt.output || '',
          toolName: evt.toolName || 'tool',
          toolArgs: evt.args ? JSON.stringify(evt.args, null, 2).slice(0, 500) : '',
          timestamp: evt.timestamp || Date.now(),
          isStreaming: false,
        });
        break;

      case 'message_start':
        if (evt.message?.role === 'user') {
          const text = (evt.message.content ?? [])
            .map((c: any) => c.text || c.content || '')
            .join('');
          if (text) msgs.push({
            id: nextId(),
            role: 'user',
            content: text,
            timestamp: evt.message.timestamp || Date.now(),
          });
        } else if (evt.message?.role === 'assistant') {
          // New assistant turn — reset buffer
          assistantBuf = '';
          assistantId = null;
          assistantTs = evt.message.timestamp || Date.now();
          assistantModel = evt.message.model || '';
        }
        break;

      case 'message_update': {
        const ame = evt.assistantMessageEvent;
        if (!ame) break;

        const model = ame.partial?.model || evt.message?.model || assistantModel;
        if (model) assistantModel = model;

        let chunk = '';
        if (ame.type === 'text_delta')  chunk = ame.delta ?? '';
        // text_end: only use if we have NO delta content yet (non-streaming model)
        if (ame.type === 'text_end' && !assistantBuf) chunk = ame.content ?? '';
        // text_start is just an empty marker — skip it

        if (chunk) {
          assistantBuf += chunk;
          flushAssistant(true);  // streaming = true while building
        }
        break;
      }

      case 'message_end':
        if (evt.message?.role === 'assistant') {
          // message_end.message.content is the authoritative complete text
          const finalText = (evt.message.content ?? [])
            .filter((c: any) => c.type === 'text')
            .map((c: any) => c.text || '')
            .join('');
          // Use finalText if buffer is empty (non-streaming) or if it's longer (more reliable)
          if (finalText && finalText.length >= assistantBuf.length) assistantBuf = finalText;
          if (!assistantModel && evt.message.model) assistantModel = evt.message.model;
          flushAssistant(false);
        }
        break;

      case 'turn_end':
        flushAssistant(false);
        break;

      case 'tool_execution_start': {
        flushAssistant(false);
        const callId = evt.toolCallId || `tool-${msgIdCounter}`;
        const id = nextId();
        toolsByCallId.set(callId, id);
        const args = evt.args ?? evt.tool?.input;
        msgs.push({
          id,
          role: 'tool',
          content: '',
          toolName: evt.toolName || evt.tool?.name || evt.name || 'tool',
          toolArgs: args ? JSON.stringify(args, null, 2).slice(0, 500) : '',
          timestamp: evt.timestamp || Date.now(),
          isStreaming: true,
        });
        break;
      }

      case 'tool_execution_update': {
        const id = evt.toolCallId ? toolsByCallId.get(evt.toolCallId) : undefined;
        const tool = id ? msgs.find(m => m.id === id) : null;
        if (tool) {
          const raw = evt.partialResult ?? evt.output ?? evt.data ?? '';
          const chunk = typeof raw === 'string' ? raw : JSON.stringify(raw);
          if (chunk) tool.content += chunk;
          tool.isStreaming = true;
        }
        break;
      }

      case 'tool_execution_end': {
        let id = evt.toolCallId ? toolsByCallId.get(evt.toolCallId) : undefined;
        if (!id) {
          // Start event missing or reordered — create entry from end
          id = nextId();
          const callId = evt.toolCallId || id;
          toolsByCallId.set(callId, id);
          const args = evt.args ?? evt.tool?.input;
          msgs.push({
            id,
            role: 'tool',
            content: '',
            toolName: evt.toolName || evt.tool?.name || 'unknown',
            toolArgs: args ? JSON.stringify(args, null, 2).slice(0, 500) : '',
            timestamp: evt.timestamp || Date.now(),
            isStreaming: false,
          });
        }
        const tool = msgs.find(m => m.id === id);
        if (tool) {
          const result = typeof evt.result === 'string'
            ? evt.result
            : evt.result != null ? JSON.stringify(evt.result, null, 2) : '';
          if (result && result.length >= tool.content.length) tool.content = result;
          if (!tool.content && evt.output) tool.content = evt.output;
          if (!tool.content) tool.content = evt.isError ? '(error)' : '(completed)';
          tool.isStreaming = false;
          if (evt.toolName && evt.toolName !== 'unknown') tool.toolName = evt.toolName;
        }
        if (evt.toolCallId) toolsByCallId.delete(evt.toolCallId);
        break;
      }

      case 'agent_end':
        flushAssistant(false);
        msgs.push({
          id: nextId(),
          role: 'system',
          content: evt.needsHuman
            ? `🙋 Agent needs your input${evt.reason ? `: ${evt.reason}` : ''}`
            : '✅ Agent turn completed',
          timestamp: Date.now(),
        });
        break;

      case 'worker.error':
      case 'shim_event': { // shim_event: legacy pi-era rows only (no longer emitted)
        const code = evt.code ?? evt.data?.code;
        if ((evt.event === 'pi_exit' || evt.event === 'agent_exit') && code !== 0)
          msgs.push({ id: nextId(), role: 'system', content: `❌ Agent process exited (code ${code})`, timestamp: Date.now() });
        break;
      }

      case 'agent_log': {
        const text = evt.message || '';
        // Skip internal emit traces if they slip through older workers
        if (text.includes('→ emit:')) break;
        msgs.push({
          id: nextId(),
          role: 'log',
          content: text,
          timestamp: evt.timestamp || Date.now(),
          logLevel: evt.level === 'error' ? 'error' : 'info',
        });
        break;
      }

      case 'git.no-changes':
        msgs.push({
          id: nextId(),
          role: 'system',
          content: `ℹ️ No git changes to push (${evt.reason || 'unchanged'})`,
          timestamp: Date.now(),
        });
        break;

      case 'git.branch-pushed':
        msgs.push({
          id: nextId(),
          role: 'system',
          content: `📤 Pushed branch \`${evt.branch}\` (${evt.commitSha?.slice(0, 7) ?? '?'})`,
          timestamp: Date.now(),
        });
        break;

      case 'git.push-failed':
        msgs.push({
          id: nextId(),
          role: 'system',
          content: `⚠️ Git push failed: ${evt.error || 'unknown error'}`,
          timestamp: Date.now(),
        });
        break;

      case 'response':
        if (!evt.success && evt.error)
          msgs.push({ id: nextId(), role: 'system', content: `⚠️ ${evt.error}`, timestamp: Date.now() });
        break;
    }
  }

  // If we ended up with a single streaming assistant message but no non-streaming flush
  // (can happen when the worker replays only partial events), mark it as complete.
  for (const m of msgs) {
    if (m.role === 'assistant' && m.isStreaming) m.isStreaming = false;
  }

  return msgs;
}

// ── Component ─────────────────────────────────────────────────────────────────

export function JobView({ jobId, onBack }: { jobId: string; onBack: () => void }) {
  const [job, setJob] = useState<Job | null>(null);
  const [rawEvents, setRawEvents] = useState<RpcEvent[]>([]);
  const [hitlPrompt, setHitlPrompt] = useState<RpcEvent | null>(null);
  const [hitlInput, setHitlInput] = useState('');
  const [showWorkerLogs, setShowWorkerLogs] = useState(
    () => localStorage.getItem('orchestra.showWorkerLogs') !== 'false'
  );
  const [followUpText, setFollowUpText] = useState('');
  const [sendingFollowUp, setSendingFollowUp] = useState(false);
  const [creatingPr, setCreatingPr] = useState(false);
  const chatRef = useRef<HTMLDivElement>(null);

  const acceptsInput = !!job && INPUT_ACCEPTING_STATUSES.has(job.status);
  const showComposer = !job || acceptsInput;
  const composerEnabled = acceptsInput && !sendingFollowUp;

  const messages = useMemo(() => {
    const assembled = assembleMessages(rawEvents, 0);
    if (job?.prompt && !assembled.find(m => m.role === 'user')) {
      assembled.unshift({
        id: 'job-prompt',
        role: 'user',
        content: job.prompt,
        timestamp: new Date(job.createdAt).getTime(),
      });
    }
    return assembled;
  }, [rawEvents, job?.prompt, job?.createdAt]);

  const visibleMessages = useMemo(
    () => showWorkerLogs ? messages : messages.filter(m => m.role !== 'log'),
    [messages, showWorkerLogs]
  );

  const scrollKey = useMemo(
    () => visibleMessages.map(m => `${m.content.length}:${m.isStreaming ? 1 : 0}`).join('|'),
    [visibleMessages]
  );

  useEffect(() => {
    fetchJob(jobId).then(setJob);
    const interval = setInterval(() => fetchJob(jobId).then(setJob), 5000);
    return () => clearInterval(interval);
  }, [jobId]);

  const seenEventIds = useRef(new Set<string>());
  const seenEventFingerprints = useRef(new Set<string>());
  const rawEventsRef = useRef<RpcEvent[]>([]);

  function addEvent(evt: RpcEvent, sseId?: string) {
    // Deduplicate by DB / SSE id
    if (sseId) {
      if (seenEventIds.current.has(sseId)) return;
      seenEventIds.current.add(sseId);
    }
    const fp = eventFingerprint(evt);
    if (fp) {
      if (seenEventFingerprints.current.has(fp)) return;
      seenEventFingerprints.current.add(fp);
    }
    const t = evt.type ?? evt.eventType;
    // Skip infra-only events (still stored in DB / events feed)
    if (!t) return;
    if (['job.created', 'job.running', 'sandbox.created', 'stream_end'].includes(t)) return;
    // HITL
    if (t === 'extension_ui_request') {
      const method = evt.method || evt.request?.type;
      if (['confirm', 'select', 'input', 'editor'].includes(method)) {
        setHitlPrompt(evt);
        return;
      }
    }
    // Dedupe echoed user.message (optimistic UI + worker replay)
    if (t === 'user.message') {
      const last = rawEventsRef.current[rawEventsRef.current.length - 1];
      const lastT = last?.type ?? (last as any)?.eventType;
      if (lastT === 'user.message' && last?.content === evt.content) return;
    }
    rawEventsRef.current = [...rawEventsRef.current, evt];
    setRawEvents([...rawEventsRef.current]);
  }

  useEffect(() => {
    let cancelled = false;
    let closeSse: (() => void) | undefined;
    rawEventsRef.current = [];
    seenEventIds.current.clear();
    seenEventFingerprints.current.clear();
    setRawEvents([]);

    // Step 1: fetch all historical events from DB
    fetchEvents({ jobId, limit: 500 }).then(historyItems => {
      if (cancelled) return;
      historyItems.reverse().forEach(item => {
        try {
          const evt = JSON.parse(item.data);
          // Normalize for UI: JobView can switch on either evt.type or evt.eventType
          if (!evt.type) {
            evt.type = item.eventType;
          }
          if (!evt.eventType) {
            evt.eventType = item.eventType;
          }
          addEvent(evt, item.id);
        } catch {}
      });

      // Step 2: subscribe to SSE for NEW events only (from last known ID)
      const lastId = historyItems[0]?.id; // historyItems are newest-first
      subscribeToEvents(
        jobId,
        (data: unknown) => {
          if (cancelled) return;
          const evt = data as RpcEvent;
          const sseId = (evt as any)._sseId;
          addEvent(evt, sseId);
        },
        lastId ? `?since=${lastId}` : undefined
      ).then(unsub => {
        if (cancelled) unsub();
        else closeSse = unsub;
      });
    });

    return () => {
      cancelled = true;
      closeSse?.();
    };
  }, [jobId]);

  // Auto-scroll on new content (including streaming deltas)
  useEffect(() => {
    if (chatRef.current) chatRef.current.scrollTop = chatRef.current.scrollHeight;
  }, [scrollKey]);

  const toggleWorkerLogs = () => {
    setShowWorkerLogs(prev => {
      const next = !prev;
      localStorage.setItem('orchestra.showWorkerLogs', String(next));
      return next;
    });
  };

  const handleHitlRespond = async (value: Record<string, unknown>) => {
    const hitlId = hitlPrompt?.id || hitlPrompt?.request?.id;
    const payload = hitlId && !value.id ? { ...value, id: hitlId } : value;
    await sendHitlResponse(jobId, payload);
    setHitlPrompt(null);
    setHitlInput('');
    setJob(prev => prev && (prev.status === 'Paused' || prev.status === 'WaitingHuman')
      ? { ...prev, status: 'Running' }
      : prev);
  };

  const handleFollowUp = async () => {
    const text = followUpText.trim();
    if (!text || sendingFollowUp || !acceptsInput) return;
    setSendingFollowUp(true);
    addEvent({ type: 'user.message', content: text, timestamp: Date.now() });
    setFollowUpText('');
    try {
      if (job?.status === 'Running') {
        await steerJob(jobId, text);
      } else {
        await followUpJob(jobId, text);
        if (job?.status === 'Paused' || job?.status === 'WaitingHuman') {
          setJob(prev => prev ? { ...prev, status: 'Running' } : prev);
        }
      }
    } catch (err) {
      console.error(err);
      alert(err instanceof Error ? err.message : 'Failed to send message');
    } finally {
      setSendingFollowUp(false);
    }
  };

  const handleCreatePr = async () => {
    if (!job) return;
    if (job.prUrl) {
      window.open(job.prUrl, '_blank');
      return;
    }
    setCreatingPr(true);
    try {
      const result = await createJobPr(job.id);
      setJob(prev => prev ? { ...prev, prUrl: result.url } : prev);
      window.open(result.url, '_blank');
    } catch (err) {
      console.error(err);
      alert(err instanceof Error ? err.message : 'Failed to create pull request');
    } finally {
      setCreatingPr(false);
    }
  };

  return (
    <div style={{
      display: 'flex',
      flexDirection: 'column',
      height: 'calc(100dvh - 5.5rem)',
      minHeight: 280,
      overflow: 'hidden',
    }}>
      {/* Header */}
      <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', padding: '0.5rem 0', borderBottom: '1px solid #333', flexShrink: 0 }}>
        <button onClick={onBack}>← Back</button>
        <h2 style={{ margin: 0, fontSize: '1.1rem' }}>Job {jobId}</h2>
        {job && <StatusBadge status={job.status} />}
        {job?.status === 'Paused' && (
          <span style={{ fontSize: '0.8rem', color: '#58a6ff' }}>Turn complete — finishing up or send follow-up ↓</span>
        )}
        {job?.status === 'WaitingHuman' && (
          <span style={{ fontSize: '0.8rem', color: '#f59e0b' }}>Agent needs input ↓</span>
        )}
        <div style={{ marginLeft: 'auto', display: 'flex', gap: '0.5rem', alignItems: 'center' }}>
          <label style={{ display: 'flex', alignItems: 'center', gap: '0.35rem', fontSize: '0.8rem', color: '#8b949e', cursor: 'pointer', userSelect: 'none' }}>
            <input
              type="checkbox"
              checked={showWorkerLogs}
              onChange={toggleWorkerLogs}
            />
            Worker logs
          </label>
          {job?.containerId && sandboxPortalUrl(job.containerId) && (
            <a
              href={sandboxPortalUrl(job.containerId)!}
              target="_blank" rel="noreferrer"
              style={{ fontSize: '0.85rem', padding: '6px 14px', border: '1px solid #444', borderRadius: '4px', backgroundColor: '#21262d', color: '#c9d1d9', textDecoration: 'none' }}
            >🖥 Sandbox</a>
          )}
          {(job?.prUrl || job?.gitCommitSha || job?.status === 'Completed') && (
            <button
              onClick={handleCreatePr}
              disabled={creatingPr || (!job.prUrl && !job.gitCommitSha && job.status !== 'Completed')}
              title={!job.gitCommitSha && !job.prUrl ? 'Waiting for git push' : undefined}
              style={{ backgroundColor: '#1a7f37', borderColor: '#1a7f37' }}
            >
              {creatingPr ? 'Creating PR…' : job.prUrl ? '🔀 View Pull Request' : '🔀 Create Pull Request'}
            </button>
          )}
          {job && ['Running', 'Queued', 'Provisioning', 'WaitingHuman', 'Paused'].includes(job.status) && (
            <button onClick={async () => { await cancelJob(jobId); fetchJob(jobId).then(setJob); }}>Cancel</button>
          )}
          {job && ['Completed', 'Failed', 'Cancelled'].includes(job.status) && !job.isArchived && (
            <button onClick={async () => { await archiveJob(jobId); fetchJob(jobId).then(setJob); }}>Archive</button>
          )}
        </div>
      </div>

      {/* Job meta + task link */}
      {job && (
        <div style={{ padding: '0.5rem 0', fontSize: '0.8rem', color: '#8b949e', display: 'flex', gap: '1rem', flexWrap: 'wrap', flexShrink: 0, alignItems: 'center' }}>
          <span>📦 {job.repoUrl.split('/').slice(-1)[0]}</span>
          <span>🌿 {job.workBranch ?? job.branch}</span>
          {job.gitCommitSha && <span title="Pushed commit">📌 {job.gitCommitSha.slice(0, 7)}</span>}
          <span>🤖 {messages.find(m => m.role === 'assistant')?.model || job.model}</span>
          {job.errorMessage && <span style={{ color: '#ef4444' }}>❌ {job.errorMessage}</span>}
          {job.taskId && (
            <span style={{ marginLeft: 'auto', display: 'flex', gap: '0.5rem', alignItems: 'center' }}>
              <span style={{ color: '#8b949e' }}>[📝</span>
              <a href={`/tasks?task=${job.taskId}`} style={{ color: '#58a6ff', cursor: 'pointer', textDecoration: 'none', fontSize: '0.75rem' }}>
                View Task
              </a>
              <span style={{ color: '#8b949e' }}>]</span>
            </span>
          )}
        </div>
      )}

      {/* Job summary (from agent run) */}
      {job?.resultSummary && (
        <div style={{ padding: '0.75rem', backgroundColor: '#0d1117', border: '1px solid #30363d', borderRadius: '6px', margin: '0.5rem 0', fontSize: '0.85rem', flexShrink: 0 }}>
          <div style={{ color: '#8b949e', marginBottom: '0.25rem', fontSize: '0.75rem', textTransform: 'uppercase', fontWeight: 600 }}>📝 Summary</div>
          <div style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-word', color: '#c9d1d9', fontFamily: 'monospace' }}>
            {job.resultSummary}
          </div>
        </div>
      )}

      {/* HITL Dialog */}
      {hitlPrompt && (
        <div style={{ padding: '1rem', backgroundColor: '#3b2a00', border: '1px solid #f59e0b', borderRadius: '6px', margin: '0.5rem 0', flexShrink: 0 }}>
          <div style={{ fontWeight: 'bold', marginBottom: '0.5rem' }}>🙋 Agent needs input</div>
          <div style={{ marginBottom: '0.75rem' }}>{hitlPrompt.request?.message || hitlPrompt.request?.title}</div>
          {hitlPrompt.request?.type === 'confirm' && (
            <div style={{ display: 'flex', gap: '0.5rem' }}>
              <button onClick={() => handleHitlRespond({ type: 'confirm_response', confirmed: true })} style={{ backgroundColor: '#1a7f37' }}>Yes</button>
              <button onClick={() => handleHitlRespond({ type: 'confirm_response', confirmed: false })}>No</button>
            </div>
          )}
          {hitlPrompt.request?.type === 'input' && (
            <div style={{ display: 'flex', gap: '0.5rem' }}>
              <input value={hitlInput} onChange={e => setHitlInput(e.target.value)}
                style={{ flex: 1, padding: '6px', backgroundColor: '#1a1a1a', color: '#fff', border: '1px solid #444', borderRadius: '4px' }}
                onKeyDown={e => e.key === 'Enter' && handleHitlRespond({ type: 'input_response', value: hitlInput })} />
              <button onClick={() => handleHitlRespond({ type: 'input_response', value: hitlInput })}>Send</button>
            </div>
          )}
        </div>
      )}

      {/* Chat feed */}
      <div ref={chatRef} style={{ flex: 1, minHeight: 0, overflow: 'auto', padding: '0.75rem 0', display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
        {visibleMessages.length === 0 && (
          <div style={{ color: '#666', textAlign: 'center', padding: '2rem' }}>
            {job?.status === 'Provisioning' ? '⏳ Provisioning worker...'
              : job?.status === 'Running' ? '⏳ Waiting for agent output...'
              : job?.status === 'WaitingHuman' ? '🙋 Agent is waiting for your input — reply below'
              : job?.status === 'Paused' ? 'Turn complete — auto-closing soon, or send a follow-up to continue'
              : job?.status === 'Queued' ? '⏳ Queued...'
              : 'No messages'}
          </div>
        )}

        {visibleMessages.map(msg => (
          <div key={msg.id} style={{ display: 'flex', gap: '0.5rem' }}>
            <div style={{
              width: 28, height: 28, borderRadius: '50%', flexShrink: 0,
              display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: '0.85rem',
              backgroundColor: msg.role === 'user' ? '#1f6feb' : msg.role === 'assistant' ? '#238636'
                : msg.role === 'tool' ? '#6e40c9' : msg.role === 'log' ? '#444' : '#333',
            }}>
              {msg.role === 'user' ? '👤' : msg.role === 'assistant' ? '🤖' : msg.role === 'tool' ? '⚙️' : msg.role === 'log' ? '📋' : 'ℹ️'}
            </div>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ fontSize: '0.75rem', color: '#8b949e', marginBottom: 2 }}>
                <span style={{ fontWeight: 600, color: '#c9d1d9' }}>
                  {msg.role === 'user' ? 'You' : msg.role === 'assistant' ? `Agent` : msg.role === 'tool' ? msg.toolName : msg.role === 'log' ? 'Worker' : 'System'}
                </span>
                {msg.model && <span> · {msg.model}</span>}
                {msg.isStreaming && <span style={{ color: '#f59e0b' }}> ●</span>}
              </div>
              {msg.role === 'tool' ? (
                <div style={{ backgroundColor: '#161b22', border: '1px solid #30363d', borderRadius: 6, padding: '0.5rem', fontSize: '0.8rem', fontFamily: 'monospace' }}>
                  {msg.toolArgs && <div style={{ color: '#8b949e', marginBottom: 4, fontSize: '0.75rem' }}>{msg.toolArgs.slice(0, 200)}</div>}
                  <pre style={{ margin: 0, whiteSpace: 'pre-wrap', wordBreak: 'break-word', color: '#c9d1d9', maxHeight: 200, overflow: 'auto' }}>
                    {msg.content.slice(0, 2000)}{msg.content.length > 2000 ? '\n...' : ''}
                  </pre>
                </div>
              ) : msg.role === 'log' ? (
                <div style={{
                  color: msg.logLevel === 'error' ? '#f85149' : '#6e7681',
                  fontFamily: 'monospace',
                  fontSize: '0.78rem',
                  whiteSpace: 'pre-wrap',
                  wordBreak: 'break-word',
                }}>{redactSecrets(msg.content)}</div>
              ) : msg.role === 'system' ? (
                <div style={{ color: '#8b949e', fontStyle: 'italic', fontSize: '0.85rem' }}>{redactSecrets(msg.content)}</div>
              ) : (
                <div style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-word', lineHeight: 1.5, fontSize: '0.9rem' }}>
                  {msg.content}
                  {msg.isStreaming && <span style={{ display: 'inline-block', width: 2, height: '1em', backgroundColor: '#58a6ff', animation: 'blink 1s infinite', verticalAlign: 'text-bottom', marginLeft: 1 }} />}
                </div>
              )}
            </div>
          </div>
        ))}
      </div>

      {/* Follow-up / steer input — pinned to bottom */}
      {showComposer && (
        <div style={{
          flexShrink: 0,
          borderTop: '1px solid #333',
          padding: '0.75rem 0',
          display: 'flex',
          flexDirection: 'column',
          gap: '0.35rem',
          backgroundColor: '#0d1117',
        }}>
          <div style={{ fontSize: '0.75rem', color: '#8b949e' }}>
            {!job
              ? 'Loading job…'
              : job.status === 'Running'
                ? 'Steer the agent while it runs (⌘/Ctrl+Enter to send)'
                : 'Send follow-up to continue the agent (⌘/Ctrl+Enter to send)'}
          </div>
          <div style={{ display: 'flex', gap: '0.5rem' }}>
            <textarea
              value={followUpText}
              onChange={e => setFollowUpText(e.target.value)}
              disabled={!composerEnabled}
              placeholder={
                !job
                  ? 'Loading…'
                  : job.status === 'WaitingHuman'
                    ? 'Agent needs your input — reply to continue...'
                    : job.status === 'Paused'
                      ? 'Send a follow-up to continue...'
                      : 'Send a message to steer the agent...'
              }
              rows={2}
              style={{
                flex: 1, resize: 'vertical', minHeight: 44, maxHeight: 120,
                padding: '8px', backgroundColor: '#161b22', color: '#c9d1d9',
                border: '1px solid #30363d', borderRadius: 6, fontSize: '0.9rem',
                opacity: composerEnabled ? 1 : 0.6,
              }}
              onKeyDown={e => {
                if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                  e.preventDefault();
                  handleFollowUp();
                }
              }}
            />
            <button
              onClick={handleFollowUp}
              disabled={!composerEnabled || !followUpText.trim()}
              style={{ alignSelf: 'flex-end', backgroundColor: '#1f6feb', minWidth: 72 }}
            >
              {sendingFollowUp ? '…' : 'Send'}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

function StatusBadge({ status }: { status: string }) {
  const colors: Record<string, string> = {
    Queued: '#666', Provisioning: '#f59e0b', Running: '#22c55e',
    Paused: '#3b82f6',
    WaitingHuman: '#f59e0b',
    Completed: '#06b6d4', Failed: '#ef4444', Cancelled: '#888',
  };
  const label = status === 'WaitingHuman' ? 'Needs input' : status === 'Paused' ? 'Turn complete' : status;
  return (
    <span style={{ padding: '2px 8px', borderRadius: 4, backgroundColor: colors[status] || '#666', color: '#fff', fontSize: '0.8rem' }}>
      {label}
    </span>
  );
}
