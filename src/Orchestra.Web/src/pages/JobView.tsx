import { useState, useEffect, useRef, useMemo } from 'react';
import { fetchJob, cancelJob, subscribeToEvents, sendHitlResponse, fetchEvents, type Job } from '../services/api';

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
}

// Raw pi SDK event — we only care about the shape we use
type RpcEvent = Record<string, any>;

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

  // Current streaming tool
  let toolId: string | null = null;

  const flushAssistant = (streaming = false) => {
    if (assistantBuf || assistantId) {
      if (assistantId) {
        // Update in-place
        const existing = msgs.find(m => m.id === assistantId);
        if (existing) {
          existing.content = assistantBuf;
          existing.model = assistantModel;
          existing.isStreaming = streaming;
        }
      } else if (assistantBuf) {
        assistantId = nextId();
        msgs.push({
          id: assistantId,
          role: 'assistant',
          content: assistantBuf,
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
    switch (evt.type) {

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
        toolId = nextId();
        msgs.push({
          id: toolId,
          role: 'tool',
          content: '',
          toolName: evt.tool?.name || evt.name || 'tool',
          toolArgs: evt.tool?.input ? JSON.stringify(evt.tool.input, null, 2).slice(0, 500) : '',
          timestamp: Date.now(),
          isStreaming: true,
        });
        break;
      }

      case 'tool_execution_update': {
        const tool = toolId ? msgs.find(m => m.id === toolId) : null;
        if (tool) tool.content += evt.output || evt.data || '';
        break;
      }

      case 'tool_execution_end': {
        const tool = toolId ? msgs.find(m => m.id === toolId) : null;
        if (tool) {
          if (!tool.content && evt.output) tool.content = evt.output;
          if (!tool.content) tool.content = '(completed)';
          tool.isStreaming = false;
        }
        toolId = null;
        break;
      }

      case 'agent_end':
        flushAssistant(false);
        msgs.push({ id: nextId(), role: 'system', content: '✅ Agent session completed', timestamp: Date.now() });
        break;

      case 'worker.error':
      case 'shim_event': {
        const code = evt.code ?? evt.data?.code;
        if (evt.event === 'pi_exit' && code !== 0)
          msgs.push({ id: nextId(), role: 'system', content: `❌ Agent process exited (code ${code})`, timestamp: Date.now() });
        break;
      }

      case 'agent_log':
        msgs.push({ id: nextId(), role: 'log', content: evt.message || '', timestamp: Date.now() });
        break;

      case 'response':
        if (!evt.success && evt.error)
          msgs.push({ id: nextId(), role: 'system', content: `⚠️ ${evt.error}`, timestamp: Date.now() });
        break;
    }
  }

  return msgs;
}

// ── Component ─────────────────────────────────────────────────────────────────

export function JobView({ jobId, onBack }: { jobId: string; onBack: () => void }) {
  const [job, setJob] = useState<Job | null>(null);
  const [rawEvents, setRawEvents] = useState<RpcEvent[]>([]);
  const [hitlPrompt, setHitlPrompt] = useState<RpcEvent | null>(null);
  const [hitlInput, setHitlInput] = useState('');
  const chatRef = useRef<HTMLDivElement>(null);

  // Assemble display messages, prepend user prompt from job if not in events
  const messages = useMemo(() => {
    const assembled = assembleMessages(rawEvents, 0);
    // If no user message from events and job has a prompt, prepend it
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

  useEffect(() => {
    fetchJob(jobId).then(setJob);
    const interval = setInterval(() => fetchJob(jobId).then(setJob), 5000);
    return () => clearInterval(interval);
  }, [jobId]);

  const seenEventIds = useRef(new Set<string>());
  const rawEventsRef = useRef<RpcEvent[]>([]);

  function addEvent(evt: RpcEvent, sseId?: string) {
    // Deduplicate
    if (sseId) {
      if (seenEventIds.current.has(sseId)) return;
      seenEventIds.current.add(sseId);
    }
    // Skip infrastructure
    if (!evt.type) return;
    if (['job.created','job.running','sandbox.created','worker.started','worker.completed','stream_end'].includes(evt.type)) return;
    // HITL
    if (evt.type === 'extension_ui_request' && ['confirm','select','input'].includes(evt.request?.type)) {
      setHitlPrompt(evt); return;
    }
    rawEventsRef.current = [...rawEventsRef.current, evt];
    setRawEvents([...rawEventsRef.current]);
  }

  useEffect(() => {
    rawEventsRef.current = [];
    seenEventIds.current.clear();
    setRawEvents([]);

    // Step 1: fetch all historical events from DB
    fetchEvents({ jobId }).then(historyItems => {
      historyItems.reverse().forEach(item => {
        try {
          const evt = JSON.parse(item.data);
          if (!evt.type) evt.type = item.eventType;
          addEvent(evt, item.id);
        } catch {}
      });

      // Step 2: subscribe to SSE for NEW events only (from last known ID)
      const lastId = historyItems[0]?.id; // historyItems are newest-first
      subscribeToEvents(
        jobId,
        (data: unknown) => {
          const evt = data as RpcEvent;
          const sseId = (evt as any)._sseId;
          addEvent(evt, sseId);
        },
        lastId ? `?since=${lastId}` : undefined
      );
    });
  }, [jobId]);

  // Auto-scroll
  useEffect(() => {
    if (chatRef.current) chatRef.current.scrollTop = chatRef.current.scrollHeight;
  }, [messages.length]);

  const handleHitlRespond = async (value: any) => {
    await sendHitlResponse(jobId, value);
    setHitlPrompt(null);
    setHitlInput('');
  };

  const handleOpenPR = () => {
    if (!job) return;
    const repoUrl = job.repoUrl;
    const branch = `orchestra/${job.id}`;
    if (repoUrl.includes('dev.azure.com') || repoUrl.includes('visualstudio.com')) {
      window.open(`${repoUrl}/pullrequestcreate?sourceRef=${branch}&targetRef=${job.branch}`, '_blank');
    } else if (repoUrl.includes('github.com')) {
      window.open(`${repoUrl.replace('.git', '')}/compare/${job.branch}...${branch}`, '_blank');
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: 'calc(100vh - 100px)' }}>
      {/* Header */}
      <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', padding: '0.5rem 0', borderBottom: '1px solid #333' }}>
        <button onClick={onBack}>← Back</button>
        <h2 style={{ margin: 0, fontSize: '1.1rem' }}>Job {jobId}</h2>
        {job && <StatusBadge status={job.status} />}
        <div style={{ marginLeft: 'auto', display: 'flex', gap: '0.5rem' }}>
          {job?.containerId && (
            <a
              href={`https://sandboxes.azure.com/sandbox-groups/32eb45e9-dda3-45f8-9574-c6f85cafee1a/rg-orchestra-v2/orchestra-sandbox-group/sandboxes/${job.containerId}`}
              target="_blank" rel="noreferrer"
              style={{ fontSize: '0.85rem', padding: '6px 14px', border: '1px solid #444', borderRadius: '4px', backgroundColor: '#21262d', color: '#c9d1d9', textDecoration: 'none' }}
            >🖥 Sandbox</a>
          )}
          {job?.status === 'Completed' && (
            <button onClick={handleOpenPR} style={{ backgroundColor: '#1a7f37', borderColor: '#1a7f37' }}>
              🔀 Open Pull Request
            </button>
          )}
          {job && ['Running', 'Queued', 'Provisioning'].includes(job.status) && (
            <button onClick={async () => { await cancelJob(jobId); fetchJob(jobId).then(setJob); }}>Cancel</button>
          )}
        </div>
      </div>

      {/* Job meta */}
      {job && (
        <div style={{ padding: '0.5rem 0', fontSize: '0.8rem', color: '#8b949e', display: 'flex', gap: '1rem', flexWrap: 'wrap' }}>
          <span>📦 {job.repoUrl.split('/').slice(-1)[0]}</span>
          <span>🌿 {job.branch}</span>
          <span>🤖 {messages.find(m => m.role === 'assistant')?.model || job.model}</span>
          {job.errorMessage && <span style={{ color: '#ef4444' }}>❌ {job.errorMessage}</span>}
        </div>
      )}

      {/* HITL Dialog */}
      {hitlPrompt && (
        <div style={{ padding: '1rem', backgroundColor: '#3b2a00', border: '1px solid #f59e0b', borderRadius: '6px', margin: '0.5rem 0' }}>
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
      <div ref={chatRef} style={{ flex: 1, overflow: 'auto', padding: '0.75rem 0', display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
        {messages.length === 0 && (
          <div style={{ color: '#666', textAlign: 'center', padding: '2rem' }}>
            {job?.status === 'Provisioning' ? '⏳ Provisioning worker...'
              : job?.status === 'Running' ? '⏳ Waiting for agent output...'
              : job?.status === 'Queued' ? '⏳ Queued...'
              : 'No messages'}
          </div>
        )}

        {messages.map(msg => (
          <div key={msg.id} style={{ display: 'flex', gap: '0.5rem' }}>
            <div style={{
              width: 28, height: 28, borderRadius: '50%', flexShrink: 0,
              display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: '0.85rem',
              backgroundColor: msg.role === 'user' ? '#1f6feb' : msg.role === 'assistant' ? '#238636'
                : msg.role === 'tool' ? '#6e40c9' : msg.role === 'log' ? '#444' : '#333',
            }}>
              {msg.role === 'user' ? '👤' : msg.role === 'assistant' ? '🤖' : msg.role === 'tool' ? '⚙️' : 'ℹ️'}
            </div>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ fontSize: '0.75rem', color: '#8b949e', marginBottom: 2 }}>
                <span style={{ fontWeight: 600, color: '#c9d1d9' }}>
                  {msg.role === 'user' ? 'You' : msg.role === 'assistant' ? `Agent` : msg.role === 'tool' ? msg.toolName : 'System'}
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
              ) : msg.role === 'system' || msg.role === 'log' ? (
                <div style={{ color: msg.role === 'log' ? '#666' : '#8b949e', fontStyle: 'italic', fontSize: '0.85rem' }}>{msg.content}</div>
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
    </div>
  );
}

function StatusBadge({ status }: { status: string }) {
  const colors: Record<string, string> = {
    Queued: '#666', Provisioning: '#f59e0b', Running: '#22c55e',
    Paused: '#3b82f6', Completed: '#06b6d4', Failed: '#ef4444', Cancelled: '#888',
  };
  return (
    <span style={{ padding: '2px 8px', borderRadius: 4, backgroundColor: colors[status] || '#666', color: '#fff', fontSize: '0.8rem' }}>
      {status}
    </span>
  );
}
