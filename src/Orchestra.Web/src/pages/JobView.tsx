import { useState } from 'react';
import { fetchJob, cancelJob, archiveJob, sendHitlResponse, followUpJob, steerJob, createJobPr, formatCost, type Job } from '../services/api';
import { TranscriptFeed } from '../components/TranscriptFeed';
import { useJobTranscript } from '../hooks/useJobTranscript';
import { usePolling } from '../hooks/usePolling';

const INPUT_ACCEPTING_STATUSES = new Set(['Running', 'Paused', 'WaitingHuman']);

function sandboxPortalUrl(containerId: string): string | null {
  const sub = import.meta.env.VITE_ACA_SUBSCRIPTION_ID;
  const rg = import.meta.env.VITE_ACA_RESOURCE_GROUP;
  const group = import.meta.env.VITE_ACA_SANDBOX_GROUP;
  if (!sub || !rg || !group) return null;
  return `https://sandboxes.azure.com/sandbox-groups/${sub}/${rg}/${group}/sandboxes/${containerId}`;
}

// Legacy HITL extension-UI request shape (older workers only).
type HitlEvent = Record<string, any>;

export function JobView({ jobId, onBack }: { jobId: string; onBack: () => void }) {
  const [job, setJob] = useState<Job | null>(null);
  const [hitlPrompt, setHitlPrompt] = useState<HitlEvent | null>(null);
  const [hitlInput, setHitlInput] = useState('');
  const [showWorkerLogs, setShowWorkerLogs] = useState(
    () => localStorage.getItem('orchestra.showWorkerLogs') !== 'false'
  );
  const [followUpText, setFollowUpText] = useState('');
  const [sendingFollowUp, setSendingFollowUp] = useState(false);
  const [creatingPr, setCreatingPr] = useState(false);

  // Shared event pipeline (agent-clients.md reducer migration): same mapping,
  // reducer, and late-delta handling as the TUI/session views.
  const { transcript, addLocalUserMessage } = useJobTranscript(jobId, setHitlPrompt);

  const acceptsInput = !!job && INPUT_ACCEPTING_STATUSES.has(job.status);
  const showComposer = !job || acceptsInput;
  const composerEnabled = acceptsInput && !sendingFollowUp;

  // Show the job prompt as the opening user message when history predates user.message events.
  const messages = (() => {
    if (job?.prompt && !transcript.messages.some(m => m.role === 'user')) {
      return [
        {
          id: 'job-prompt',
          role: 'user' as const,
          content: job.prompt,
          timestamp: new Date(job.createdAt).getTime(),
        },
        ...transcript.messages,
      ];
    }
    return transcript.messages;
  })();

  usePolling(() => { fetchJob(jobId).then(setJob); }, 5000, [jobId]);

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
    addLocalUserMessage(text);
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

  const emptyText =
    job?.status === 'Provisioning' ? '⏳ Provisioning worker...'
      : job?.status === 'Running' ? '⏳ Waiting for agent output...'
      : job?.status === 'WaitingHuman' ? '🙋 Agent is waiting for your input — reply below'
      : job?.status === 'Paused' ? 'Turn complete — auto-closing soon, or send a follow-up to continue'
      : job?.status === 'Queued' ? '⏳ Queued...'
      : 'No messages';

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
          <span>🤖 {messages.find(m => m.role === 'assistant')?.model || transcript.model || job.model}</span>
          <span title={`${job.inputTokens ?? 0} in / ${job.outputTokens ?? 0} out tokens`}>💵 {formatCost(job.costUsd)}</span>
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

      {/* HITL Dialog (legacy extension-UI requests from older workers) */}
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

      {/* Chat feed — shared renderer */}
      <TranscriptFeed messages={messages} showLogs={showWorkerLogs} emptyText={emptyText} />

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
