import { useEffect, useRef, useState } from 'react';
import {
  createRemoteSession,
  createEmptyTranscript,
  type RemoteSession,
  type TranscriptState,
} from '@orchestra/agent-client/remote';
import { getAccessToken } from '../auth/msalConfig';
import { fetchSession, fetchRepos, addSessionRepo, type Session, type Repo } from '../services/api';
import { TranscriptFeed } from '../components/TranscriptFeed';
import { SessionStatusBadge, SESSION_ACTIVE_STATUSES } from '../components/SessionStatus';

/**
 * Session detail: attach to a remote session (event-log rehydration, then live
 * SSE) via the same RemoteSession client the TUI uses, and drive it — send
 * follow-ups, create the PR, end it. Closing the page detaches; the session
 * keeps running on its sandbox (spec/openspecs/web-portal-agent.md).
 */
export function SessionView({ sessionId, onBack }: { sessionId: string; onBack: () => void }) {
  const [transcript, setTranscript] = useState<TranscriptState>(createEmptyTranscript);
  const [meta, setMeta] = useState<Session | null>(null);
  const [notFound, setNotFound] = useState(false);
  const [connectError, setConnectError] = useState<string | null>(null);
  const [input, setInput] = useState('');
  const [sending, setSending] = useState(false);
  const [creatingPr, setCreatingPr] = useState(false);
  const [ending, setEnding] = useState(false);
  const [showLogs, setShowLogs] = useState(
    () => localStorage.getItem('orchestra.showWorkerLogs') !== 'false',
  );
  const [repos, setRepos] = useState<Repo[]>([]);
  const [addingRepo, setAddingRepo] = useState(false);
  const [showAddRepo, setShowAddRepo] = useState(false);
  const sessionRef = useRef<RemoteSession | null>(null);

  useEffect(() => {
    const session = createRemoteSession({
      apiUrl: '', // same-origin
      jobId: sessionId,
      origin: 'web',
      token: async () => {
        try { return await getAccessToken(); } catch { return undefined; }
      },
    });
    sessionRef.current = session;
    const unsubscribe = session.subscribe(() => setTranscript(session.getTranscript()));
    session.start()
      .then(() => setTranscript(session.getTranscript()))
      .catch((err) => setConnectError(err instanceof Error ? err.message : String(err)));
    return () => {
      unsubscribe();
      session.dispose(); // detach — never ends the session
      sessionRef.current = null;
    };
  }, [sessionId]);

  useEffect(() => {
    const load = () => {
      fetchSession(sessionId)
        .then((s) => (s ? setMeta(s) : setNotFound(true)))
        .catch(() => undefined);
    };
    load();
    const interval = setInterval(load, 5000);
    return () => clearInterval(interval);
  }, [sessionId]);

  useEffect(() => {
    fetchRepos().then(setRepos).catch(() => undefined);
  }, []);

  const active = !!meta && SESSION_ACTIVE_STATUSES.has(meta.status);
  const composerEnabled = active && !sending;
  const hasRepo = !!meta?.repoUrl;

  // Registry repos not already in the session — candidates for mid-session add.
  const sessionRepoUrls = new Set([
    ...(meta?.repoUrl ? [meta.repoUrl.toLowerCase()] : []),
    ...((meta?.repos ?? []).map((r) => r.url.toLowerCase())),
  ]);
  const addableRepos = repos.filter((r) => !sessionRepoUrls.has(r.url.toLowerCase()));

  const handleAddRepo = async (repoId: string) => {
    setAddingRepo(true);
    try {
      const updated = await addSessionRepo(sessionId, repoId);
      setMeta(updated);
      setShowAddRepo(false);
    } catch (err) {
      alert(err instanceof Error ? err.message : 'Failed to add repo');
    } finally {
      setAddingRepo(false);
    }
  };

  const handleSend = async () => {
    const text = input.trim();
    if (!text || !composerEnabled || !sessionRef.current) return;
    setSending(true);
    setInput('');
    try {
      await sessionRef.current.submitFollowUp(text);
    } catch (err) {
      alert(err instanceof Error ? err.message : 'Failed to send message');
    } finally {
      setSending(false);
    }
  };

  const handleCreatePr = async () => {
    if (meta?.prUrl) {
      window.open(meta.prUrl, '_blank');
      return;
    }
    if (!sessionRef.current) return;
    setCreatingPr(true);
    try {
      const result = await sessionRef.current.createPullRequest();
      if (result.url) {
        setMeta((prev) => (prev ? { ...prev, prUrl: result.url } : prev));
        window.open(result.url, '_blank');
      }
    } catch (err) {
      alert(err instanceof Error ? err.message : 'Failed to create pull request');
    } finally {
      setCreatingPr(false);
    }
  };

  const handleEnd = async () => {
    if (!window.confirm('End this session? The worker pushes its final state and exits.')) return;
    setEnding(true);
    try {
      await sessionRef.current?.abort();
    } finally {
      setEnding(false);
    }
  };

  const toggleLogs = () => {
    setShowLogs((prev) => {
      localStorage.setItem('orchestra.showWorkerLogs', String(!prev));
      return !prev;
    });
  };

  if (notFound) {
    return (
      <div style={{ padding: '2rem', color: '#8b949e' }}>
        <button onClick={onBack}>← Back</button>
        <p>Session {sessionId} not found (it may have been an autonomous job — check Jobs).</p>
      </div>
    );
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: 'calc(100dvh - 5.5rem)', minHeight: 280, overflow: 'hidden' }}>
      {/* Header */}
      <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', padding: '0.5rem 0', borderBottom: '1px solid #333', flexShrink: 0 }}>
        <button onClick={onBack}>← Back</button>
        <h2 style={{ margin: 0, fontSize: '1.1rem' }}>Session {sessionId.slice(0, 12)}</h2>
        {meta && <SessionStatusBadge status={meta.status} />}
        {transcript.status === 'needs_human' && (
          <span style={{ fontSize: '0.8rem', color: '#f59e0b' }}>Agent needs input ↓</span>
        )}
        <div style={{ marginLeft: 'auto', display: 'flex', gap: '0.5rem', alignItems: 'center' }}>
          <label style={{ display: 'flex', alignItems: 'center', gap: '0.35rem', fontSize: '0.8rem', color: '#8b949e', cursor: 'pointer', userSelect: 'none' }}>
            <input type="checkbox" checked={showLogs} onChange={toggleLogs} />
            Worker logs
          </label>
          {meta?.repoUrl && (
            <button
              onClick={handleCreatePr}
              disabled={creatingPr}
              style={{ backgroundColor: '#1a7f37', borderColor: '#1a7f37' }}
            >
              {creatingPr ? 'Creating PR…' : meta?.prUrl ? '🔀 View Pull Request' : '🔀 Create Pull Request'}
            </button>
          )}
          {active && (
            <button onClick={handleEnd} disabled={ending}>{ending ? 'Ending…' : 'End session'}</button>
          )}
        </div>
      </div>

      {/* Meta */}
      {meta && (
        <div style={{ padding: '0.5rem 0', fontSize: '0.8rem', color: '#8b949e', display: 'flex', gap: '1rem', flexWrap: 'wrap', flexShrink: 0, alignItems: 'center' }}>
          {meta.repos && meta.repos.length > 0
            ? meta.repos.map((r) => (
                <span key={r.name}>
                  📦 {r.name}
                  {r.prUrl && <> · <a href={r.prUrl} target="_blank" rel="noreferrer" style={{ color: '#58a6ff' }}>PR</a></>}
                </span>
              ))
            : meta.repoUrl
              ? <>
                  <span>📦 {meta.repoUrl.split('/').slice(-1)[0]}</span>
                  <span style={{ fontFamily: 'monospace' }}>🌿 {meta.branch}</span>
                </>
              : <span>💬 chat-only (no repo)</span>}
          {meta.repos && meta.repos.length > 0 && (
            <span style={{ fontFamily: 'monospace' }}>🌿 {meta.branch}</span>
          )}
          <span>🤖 {transcript.model || meta.model}</span>
          <span>Created {new Date(meta.createdAt).toLocaleString()}</span>
          {hasRepo && active && (
            showAddRepo ? (
              <span style={{ display: 'inline-flex', gap: '0.35rem', alignItems: 'center' }}>
                <select
                  disabled={addingRepo}
                  defaultValue=""
                  onChange={(e) => e.target.value && handleAddRepo(e.target.value)}
                  style={{ fontSize: '0.8rem', backgroundColor: '#161b22', color: '#c9d1d9', border: '1px solid #30363d', borderRadius: 4, padding: '2px' }}
                >
                  <option value="" disabled>{addingRepo ? 'Adding…' : 'Select repo…'}</option>
                  {addableRepos.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
                </select>
                <button onClick={() => setShowAddRepo(false)} style={{ fontSize: '0.75rem' }}>✕</button>
              </span>
            ) : (
              <button onClick={() => setShowAddRepo(true)} style={{ fontSize: '0.75rem' }} title="Add a registry repo to this session">+ Add repo</button>
            )
          )}
        </div>
      )}

      {connectError && (
        <div style={{ color: '#f85149', padding: '0.5rem 0', flexShrink: 0 }}>{connectError}</div>
      )}

      <TranscriptFeed
        messages={transcript.messages}
        showLogs={showLogs}
        emptyText={meta && !active ? 'Session ended — no transcript recorded' : '⏳ Connecting to session…'}
      />

      {/* Composer */}
      <div style={{ flexShrink: 0, borderTop: '1px solid #333', padding: '0.75rem 0', display: 'flex', flexDirection: 'column', gap: '0.35rem', backgroundColor: '#0d1117' }}>
        <div style={{ fontSize: '0.75rem', color: '#8b949e' }}>
          {!meta ? 'Loading session…'
            : !active ? 'Session ended — transcript is read-only'
            : transcript.status === 'needs_human' ? 'Agent is waiting for your answer (⌘/Ctrl+Enter to send)'
            : 'Send a message to the agent (⌘/Ctrl+Enter to send)'}
        </div>
        <div style={{ display: 'flex', gap: '0.5rem' }}>
          <textarea
            value={input}
            onChange={(e) => setInput(e.target.value)}
            disabled={!composerEnabled}
            placeholder={!active ? 'Session ended' : transcript.status === 'needs_human' ? 'Agent needs your input — reply to continue…' : 'Message the agent…'}
            rows={2}
            style={{
              flex: 1, resize: 'vertical', minHeight: 44, maxHeight: 120,
              padding: '8px', backgroundColor: '#161b22', color: '#c9d1d9',
              border: '1px solid #30363d', borderRadius: 6, fontSize: '0.9rem',
              opacity: composerEnabled ? 1 : 0.6,
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                e.preventDefault();
                handleSend();
              }
            }}
          />
          <button
            onClick={handleSend}
            disabled={!composerEnabled || !input.trim()}
            style={{ alignSelf: 'flex-end', backgroundColor: '#1f6feb', minWidth: 72 }}
          >
            {sending ? '…' : 'Send'}
          </button>
        </div>
      </div>
    </div>
  );
}
