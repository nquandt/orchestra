import { useState, useEffect, useRef } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { fetchJob, cancelJob, subscribeToEvents, sendHitlResponse, type Job } from '../services/api';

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

interface RpcEvent {
  type: string;
  [key: string]: any;
}

export function JobView({ jobId }: { jobId: string }) {
  const navigate = useNavigate();
  const [job, setJob] = useState<Job | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [hitlPrompt, setHitlPrompt] = useState<RpcEvent | null>(null);
  const [hitlInput, setHitlInput] = useState('');
  const chatRef = useRef<HTMLDivElement>(null);
  const currentAssistantMsg = useRef<string>('');
  const messageIdCounter = useRef(0);

  const nextId = () => `msg-${messageIdCounter.current++}`;

  useEffect(() => {
    fetchJob(jobId).then(setJob);
    const interval = setInterval(() => fetchJob(jobId).then(setJob), 5000);
    return () => clearInterval(interval);
  }, [jobId]);

  useEffect(() => {
    const unsub = subscribeToEvents(jobId, (evt: RpcEvent) => {
      switch (evt.type) {
        case 'message_start':
          if (evt.message?.role === 'user') {
            const text = evt.message.content
              ?.map((c: any) => c.text || '')
              .join('') || '';
            if (text) {
              setMessages(prev => [...prev, {
                id: nextId(),
                role: 'user',
                content: text,
                timestamp: evt.message.timestamp || Date.now(),
              }]);
            }
          } else if (evt.message?.role === 'assistant') {
            currentAssistantMsg.current = '';
          }
          break;

        case 'message_update':
          if (evt.assistantMessageEvent?.type === 'text_delta') {
            const delta = evt.assistantMessageEvent.delta || evt.delta?.text || '';
            currentAssistantMsg.current += delta;
            const model = evt.message?.model || evt.assistantMessageEvent?.partial?.model || '';

            setMessages(prev => {
              const existing = prev.findIndex(m => m.isStreaming && m.role === 'assistant');
              if (existing >= 0) {
                const updated = [...prev];
                updated[existing] = {
                  ...updated[existing],
                  content: currentAssistantMsg.current,
                  model,
                };
                return updated;
              }
              return [...prev, {
                id: nextId(),
                role: 'assistant',
                content: currentAssistantMsg.current,
                timestamp: Date.now(),
                model,
                isStreaming: true,
              }];
            });
          }
          // Also handle direct delta format
          if (evt.delta?.type === 'text_delta' && evt.message?.role === 'assistant') {
            const delta = evt.delta.text || '';
            currentAssistantMsg.current += delta;
            setMessages(prev => {
              const existing = prev.findIndex(m => m.isStreaming && m.role === 'assistant');
              if (existing >= 0) {
                const updated = [...prev];
                updated[existing] = { ...updated[existing], content: currentAssistantMsg.current };
                return updated;
              }
              return [...prev, {
                id: nextId(),
                role: 'assistant',
                content: currentAssistantMsg.current,
                timestamp: Date.now(),
                isStreaming: true,
              }];
            });
          }
          break;

        case 'message_end':
          if (evt.message?.role === 'assistant') {
            setMessages(prev =>
              prev.map(m => m.isStreaming ? { ...m, isStreaming: false } : m)
            );
            currentAssistantMsg.current = '';
          }
          break;

        case 'tool_execution_start':
          setMessages(prev => [...prev, {
            id: nextId(),
            role: 'tool',
            content: '',
            toolName: evt.tool?.name || evt.name || 'unknown',
            toolArgs: evt.tool?.input ? JSON.stringify(evt.tool.input, null, 2).slice(0, 500) : '',
            timestamp: Date.now(),
            isStreaming: true,
          }]);
          break;

        case 'tool_execution_update':
          // Update tool output
          setMessages(prev => {
            const lastTool = [...prev].reverse().find(m => m.role === 'tool' && m.isStreaming);
            if (lastTool) {
              return prev.map(m => m.id === lastTool.id
                ? { ...m, content: m.content + (evt.output || evt.data || '') }
                : m
              );
            }
            return prev;
          });
          break;

        case 'tool_execution_end':
          setMessages(prev =>
            prev.map(m => (m.role === 'tool' && m.isStreaming)
              ? { ...m, isStreaming: false, content: m.content || evt.output || '(completed)' }
              : m
            )
          );
          break;

        case 'turn_start':
          // Visual separator
          break;

        case 'agent_log':
          // pi stderr forwarded by the shim — show as collapsible log in the feed
          setMessages(prev => [...prev, {
            id: nextId(),
            role: 'log',
            content: evt.message || '',
            timestamp: Date.now(),
          }]);
          break;

        case 'agent_end':
          setMessages(prev => [...prev, {
            id: nextId(),
            role: 'system',
            content: '✅ Agent session completed',
            timestamp: Date.now(),
          }]);
          break;

        case 'shim_event':
          if (evt.event === 'pi_exit') {
            setMessages(prev => [...prev, {
              id: nextId(),
              role: 'system',
              content: evt.code === 0
                ? '✅ Agent process exited normally'
                : `❌ Agent process exited with code ${evt.code}`,
              timestamp: Date.now(),
            }]);
          }
          break;

        case 'response':
          if (!evt.success && evt.error) {
            setMessages(prev => [...prev, {
              id: nextId(),
              role: 'system',
              content: `⚠️ ${evt.error}`,
              timestamp: Date.now(),
            }]);
          }
          break;

        case 'extension_ui_request':
          if (['confirm', 'select', 'input'].includes(evt.request?.type)) {
            setHitlPrompt(evt);
          }
          break;
      }
    });

    return () => {
      unsub();
    };
  }, [jobId]);

  // Auto-scroll
  useEffect(() => {
    if (chatRef.current) {
      chatRef.current.scrollTop = chatRef.current.scrollHeight;
    }
  }, [messages]);

  const handleHitlRespond = async (value: any) => {
    await sendHitlResponse(jobId, value);
    setHitlPrompt(null);
    setHitlInput('');
  };

  const handleOpenPR = () => {
    if (!job) return;
    // Build ADO PR URL
    // Format: https://dev.azure.com/{org}/{project}/_git/{repo}/pullrequestcreate?sourceRef=orchestra/{jobId}
    const repoUrl = job.repoUrl;
    if (repoUrl.includes('dev.azure.com') || repoUrl.includes('visualstudio.com')) {
      // Parse ADO URL and construct PR creation link
      const prUrl = `${repoUrl.replace('/_git/', '/_git/')}/pullrequestcreate?sourceRef=orchestra/${job.id}&targetRef=${job.branch}`;
      window.open(prUrl, '_blank');
    } else if (repoUrl.includes('github.com')) {
      // GitHub PR URL
      const ghUrl = repoUrl.replace('.git', '') + `/compare/${job.branch}...orchestra/${job.id}`;
      window.open(ghUrl, '_blank');
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: 'calc(100vh - 100px)' }}>
      {/* Header */}
      <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', padding: '0.5rem 0', borderBottom: '1px solid #333' }}>
        <button onClick={() => navigate({ to: '/jobs' })}>← Back</button>
        <h2 style={{ margin: 0, fontSize: '1.1rem' }}>Job {jobId}</h2>
        {job && <StatusBadge status={job.status} />}
        <div style={{ marginLeft: 'auto', display: 'flex', gap: '0.5rem' }}>
          {job?.containerId && (
            <a
              href={`https://sandboxes.azure.com/sandbox-groups/32eb45e9-dda3-45f8-9574-c6f85cafee1a/rg-orchestra-v2/orchestra-sandbox-group/sandboxes/${job.containerId}`}
              target="_blank"
              rel="noreferrer"
              style={{ fontSize: '0.85rem', padding: '6px 14px', border: '1px solid #444', borderRadius: '4px', backgroundColor: '#21262d', color: '#c9d1d9', textDecoration: 'none' }}
            >
              🖥 Sandbox
            </a>
          )}
          {job?.status === 'Completed' && (
            <button onClick={handleOpenPR} style={{ backgroundColor: '#1a7f37', borderColor: '#1a7f37' }}>
              🔀 Open Pull Request
            </button>
          )}
          {job && ['Running', 'Queued', 'Provisioning'].includes(job.status) && (
            <button onClick={async () => { await cancelJob(jobId); fetchJob(jobId).then(setJob); }}>
              Cancel
            </button>
          )}
        </div>
      </div>

      {/* Job Info */}
      {job && (
        <div style={{ padding: '0.5rem 0', fontSize: '0.8rem', color: '#8b949e', display: 'flex', gap: '1rem', flexWrap: 'wrap' }}>
          <span>📦 {job.repoUrl.split('/').slice(-1)[0]}</span>
          <span>🌿 {job.branch}</span>
          <span>🤖 {job.model}</span>
          {job.errorMessage && <span style={{ color: '#ef4444' }}>❌ {job.errorMessage}</span>}
        </div>
      )}

      {/* HITL Dialog */}
      {hitlPrompt && (
        <div style={{ padding: '1rem', backgroundColor: '#3b2a00', border: '1px solid #f59e0b', borderRadius: '6px', margin: '0.5rem 0' }}>
          <div style={{ marginBottom: '0.5rem', fontWeight: 'bold' }}>🙋 Agent needs your input</div>
          <div style={{ marginBottom: '0.75rem' }}>{hitlPrompt.request?.message || hitlPrompt.request?.title || 'Please respond'}</div>

          {hitlPrompt.request?.type === 'confirm' && (
            <div style={{ display: 'flex', gap: '0.5rem' }}>
              <button onClick={() => handleHitlRespond({ type: 'confirm_response', confirmed: true })} style={{ backgroundColor: '#1a7f37' }}>Yes</button>
              <button onClick={() => handleHitlRespond({ type: 'confirm_response', confirmed: false })}>No</button>
            </div>
          )}

          {hitlPrompt.request?.type === 'select' && hitlPrompt.request?.options && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.25rem' }}>
              {hitlPrompt.request.options.map((opt: any, i: number) => (
                <button key={i} onClick={() => handleHitlRespond({ type: 'select_response', value: opt.value ?? opt })}>
                  {opt.label ?? opt}
                </button>
              ))}
            </div>
          )}

          {hitlPrompt.request?.type === 'input' && (
            <div style={{ display: 'flex', gap: '0.5rem' }}>
              <input
                value={hitlInput}
                onChange={(e) => setHitlInput(e.target.value)}
                style={{ flex: 1, padding: '6px', backgroundColor: '#1a1a1a', color: '#fff', border: '1px solid #444', borderRadius: '4px' }}
                onKeyDown={(e) => e.key === 'Enter' && handleHitlRespond({ type: 'input_response', value: hitlInput })}
              />
              <button onClick={() => handleHitlRespond({ type: 'input_response', value: hitlInput })}>Send</button>
            </div>
          )}
        </div>
      )}

      {/* Chat Feed */}
      <div
        ref={chatRef}
        style={{
          flex: 1,
          overflow: 'auto',
          padding: '0.75rem 0',
          display: 'flex',
          flexDirection: 'column',
          gap: '0.5rem',
        }}
      >
        {messages.length === 0 && (
          <div style={{ color: '#666', textAlign: 'center', padding: '2rem' }}>
            {job?.status === 'Provisioning' ? '⏳ Provisioning worker...'
              : job?.status === 'Running' ? '⏳ Waiting for agent output...'
              : job?.status === 'Queued' ? '⏳ Job queued...'
              : 'No messages yet'}
          </div>
        )}

        {messages.map((msg) => (
          <div key={msg.id} style={{ display: 'flex', gap: '0.5rem' }}>
            {/* Avatar */}
            <div style={{
              width: '28px', height: '28px', borderRadius: '50%', flexShrink: 0,
              display: 'flex', alignItems: 'center', justifyContent: 'center',
              fontSize: '0.85rem',
              backgroundColor: msg.role === 'user' ? '#1f6feb' : msg.role === 'assistant' ? '#238636' : msg.role === 'tool' ? '#6e40c9' : msg.role === 'log' ? '#444' : '#333',
            }}>
              {msg.role === 'user' ? '👤' : msg.role === 'assistant' ? '🤖' : msg.role === 'tool' ? '⚙️' : 'ℹ️'}
            </div>

            {/* Message */}
            <div style={{ flex: 1, minWidth: 0 }}>
              {/* Header */}
              <div style={{ fontSize: '0.75rem', color: '#8b949e', marginBottom: '2px' }}>
                <span style={{ fontWeight: 600, color: '#c9d1d9' }}>
                  {msg.role === 'user' ? 'You' : msg.role === 'assistant' ? 'Agent' : msg.role === 'tool' ? msg.toolName : 'System'}
                </span>
                {msg.model && <span> · {msg.model}</span>}
                {msg.isStreaming && <span style={{ color: '#f59e0b' }}> ●</span>}
              </div>

              {/* Content */}
              {msg.role === 'tool' ? (
                <div style={{
                  backgroundColor: '#161b22', border: '1px solid #30363d', borderRadius: '6px',
                  padding: '0.5rem', fontSize: '0.8rem', fontFamily: 'monospace',
                }}>
                  {msg.toolArgs && (
                    <div style={{ color: '#8b949e', marginBottom: '0.25rem', fontSize: '0.75rem' }}>
                      {msg.toolArgs.slice(0, 200)}{msg.toolArgs.length > 200 ? '...' : ''}
                    </div>
                  )}
                  <pre style={{ margin: 0, whiteSpace: 'pre-wrap', wordBreak: 'break-word', color: '#c9d1d9', maxHeight: '200px', overflow: 'auto' }}>
                    {msg.content.slice(0, 2000)}{msg.content.length > 2000 ? '\n...(truncated)' : ''}
                  </pre>
                </div>
              ) : msg.role === 'system' ? (
                <div style={{ color: '#8b949e', fontStyle: 'italic', fontSize: '0.85rem' }}>{msg.content}</div>
              ) : (
                <div style={{
                  whiteSpace: 'pre-wrap', wordBreak: 'break-word',
                  lineHeight: '1.5', fontSize: '0.9rem',
                }}>
                  {msg.content}
                  {msg.isStreaming && <span className="cursor" style={{ display: 'inline-block', width: '2px', height: '1em', backgroundColor: '#58a6ff', animation: 'blink 1s infinite', verticalAlign: 'text-bottom', marginLeft: '1px' }} />}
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
    <span style={{ padding: '2px 8px', borderRadius: '4px', backgroundColor: colors[status] || '#666', color: '#fff', fontSize: '0.8rem' }}>
      {status}
    </span>
  );
}
