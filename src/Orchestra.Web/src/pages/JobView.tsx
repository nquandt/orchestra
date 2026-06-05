import { useState, useEffect, useRef } from 'react';
import { fetchJob, cancelJob, subscribeToEvents, sendHitlResponse, type Job } from '../services/api';

interface RpcEvent {
  type: string;
  [key: string]: any;
}

export function JobView({ jobId, onBack }: { jobId: string; onBack: () => void }) {
  const [job, setJob] = useState<Job | null>(null);
  const [events, setEvents] = useState<RpcEvent[]>([]);
  const [output, setOutput] = useState('');
  const [currentTool, setCurrentTool] = useState<string | null>(null);
  const [hitlPrompt, setHitlPrompt] = useState<RpcEvent | null>(null);
  const [hitlInput, setHitlInput] = useState('');
  const outputRef = useRef<HTMLPreElement>(null);

  useEffect(() => {
    fetchJob(jobId).then(setJob);
    const interval = setInterval(() => fetchJob(jobId).then(setJob), 3000);
    return () => clearInterval(interval);
  }, [jobId]);

  useEffect(() => {
    const unsub = subscribeToEvents(jobId, (evt: RpcEvent) => {
      setEvents((prev) => [...prev, evt]);

      switch (evt.type) {
        case 'message_update':
          if (evt.message?.role === 'assistant' && evt.delta?.type === 'text_delta') {
            setOutput((prev) => prev + (evt.delta.text || ''));
          }
          break;
        case 'tool_execution_start':
          setCurrentTool(evt.tool?.name || evt.name || 'unknown');
          break;
        case 'tool_execution_end':
          setCurrentTool(null);
          break;
        case 'turn_start':
          // New turn separator
          setOutput((prev) => prev + '\n\n--- Turn ---\n\n');
          break;
        // HITL: extension UI requests
        case 'extension_ui_request':
          if (['confirm', 'select', 'input'].includes(evt.request?.type)) {
            setHitlPrompt(evt);
          }
          break;
        // Shim events
        case 'shim_event':
          if (evt.event === 'pi_exit') {
            setOutput((prev) => prev + `\n\n[Agent exited with code ${evt.code}]`);
          }
          break;
      }
    });

    return unsub;
  }, [jobId]);

  // Auto-scroll
  useEffect(() => {
    if (outputRef.current) {
      outputRef.current.scrollTop = outputRef.current.scrollHeight;
    }
  }, [output]);

  const handleHitlRespond = async (value: any) => {
    await sendHitlResponse(jobId, value);
    setHitlPrompt(null);
    setHitlInput('');
  };

  return (
    <div>
      <div style={{ display: 'flex', alignItems: 'center', gap: '1rem', marginBottom: '1rem' }}>
        <button onClick={onBack}>← Back</button>
        <h2 style={{ margin: 0 }}>Job {jobId}</h2>
        {job && <StatusBadge status={job.status} />}
        {job && ['Running', 'Queued', 'Provisioning'].includes(job?.status || '') && (
          <button onClick={async () => { await cancelJob(jobId); fetchJob(jobId).then(setJob); }} style={{ marginLeft: 'auto' }}>
            Cancel
          </button>
        )}
      </div>

      {job && (
        <div style={{ marginBottom: '1rem', padding: '0.75rem', backgroundColor: '#1a1a1a', borderRadius: '6px', fontSize: '0.85rem' }}>
          <div><strong>Repo:</strong> {job.repoUrl}</div>
          <div><strong>Branch:</strong> {job.branch}</div>
          <div><strong>Model:</strong> {job.model}</div>
          <div><strong>Prompt:</strong> {job.prompt}</div>
          {job.errorMessage && <div style={{ color: '#ef4444' }}><strong>Error:</strong> {job.errorMessage}</div>}
        </div>
      )}

      {currentTool && (
        <div style={{ padding: '0.5rem', backgroundColor: '#1e3a5f', borderRadius: '4px', marginBottom: '0.5rem', fontSize: '0.85rem' }}>
          ⚙️ Running tool: <strong>{currentTool}</strong>
        </div>
      )}

      {/* HITL Dialog */}
      {hitlPrompt && (
        <div style={{ padding: '1rem', backgroundColor: '#3b2a00', border: '1px solid #f59e0b', borderRadius: '6px', marginBottom: '0.5rem' }}>
          <div style={{ marginBottom: '0.5rem', fontWeight: 'bold' }}>🙋 Agent needs your input</div>
          <div style={{ marginBottom: '0.75rem' }}>{hitlPrompt.request?.message || hitlPrompt.request?.title || 'Please respond'}</div>
          
          {hitlPrompt.request?.type === 'confirm' && (
            <div style={{ display: 'flex', gap: '0.5rem' }}>
              <button onClick={() => handleHitlRespond({ type: 'confirm_response', confirmed: true })}>Yes</button>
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

      {/* Agent Output */}
      <pre
        ref={outputRef}
        style={{
          backgroundColor: '#0d1117',
          color: '#c9d1d9',
          padding: '1rem',
          borderRadius: '6px',
          minHeight: '300px',
          maxHeight: '60vh',
          overflow: 'auto',
          whiteSpace: 'pre-wrap',
          wordBreak: 'break-word',
          fontFamily: 'monospace',
          fontSize: '0.85rem',
          lineHeight: '1.5',
        }}
      >
        {output || (job?.status === 'Running' ? 'Waiting for agent output...' : job?.status === 'Provisioning' ? 'Provisioning worker...' : 'No output yet')}
      </pre>

      {/* Raw Events (collapsible) */}
      <details style={{ marginTop: '1rem' }}>
        <summary style={{ cursor: 'pointer', color: '#888' }}>Raw Events ({events.length})</summary>
        <pre style={{ fontSize: '0.75rem', maxHeight: '200px', overflow: 'auto', backgroundColor: '#0d1117', padding: '0.5rem', borderRadius: '4px' }}>
          {events.map((e, i) => `${i}: ${JSON.stringify(e)}`).join('\n')}
        </pre>
      </details>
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
