import { useEffect, useState } from 'react';
import { Link } from '@tanstack/react-router';
import { fetchSessions, endSession, type Session } from '../services/api';

export const SESSION_ACTIVE_STATUSES = new Set(['Queued', 'Provisioning', 'Running', 'Paused', 'WaitingHuman']);

export function SessionStatusBadge({ status }: { status: string }) {
  const colors: Record<string, string> = {
    Queued: '#666', Provisioning: '#f59e0b', Running: '#22c55e',
    Paused: '#3b82f6', WaitingHuman: '#f59e0b',
    Completed: '#06b6d4', Failed: '#ef4444', Cancelled: '#888',
  };
  // WaitingHuman is the "agent asked you something" signal — keep it loud.
  const label = status === 'WaitingHuman' ? '🙋 Needs input' : status === 'Paused' ? 'Waiting for you' : status;
  return (
    <span style={{ padding: '2px 8px', borderRadius: 4, backgroundColor: colors[status] || '#666', color: '#fff', fontSize: '0.8rem', fontWeight: status === 'WaitingHuman' ? 700 : 400 }}>
      {label}
    </span>
  );
}

export function SessionsPage() {
  const [sessions, setSessions] = useState<Session[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [endingId, setEndingId] = useState<string | null>(null);

  const load = () => {
    fetchSessions()
      .then((list) => { setSessions(list); setError(null); })
      .catch((err) => setError(err instanceof Error ? err.message : String(err)));
  };

  useEffect(() => {
    load();
    const interval = setInterval(load, 5000);
    return () => clearInterval(interval);
  }, []);

  const handleEnd = async (id: string) => {
    if (!window.confirm(`End session ${id}? The worker pushes its final state and exits.`)) return;
    setEndingId(id);
    try {
      await endSession(id);
      load();
    } catch (err) {
      alert(err instanceof Error ? err.message : 'Failed to end session');
    } finally {
      setEndingId(null);
    }
  };

  return (
    <div>
      <div style={{ display: 'flex', alignItems: 'baseline', gap: '0.75rem', marginBottom: '0.75rem' }}>
        <h2 style={{ margin: 0, fontSize: '1.1rem' }}>Interactive Sessions</h2>
        <span style={{ color: '#8b949e', fontSize: '0.8rem' }}>
          Live agent sessions on cloud sandboxes — start one with <code>orca agent tui --remote</code>
        </span>
      </div>

      {error && <div style={{ color: '#f85149', marginBottom: '0.75rem' }}>{error}</div>}
      {sessions === null && !error && <div style={{ color: '#8b949e' }}>Loading…</div>}
      {sessions !== null && sessions.length === 0 && (
        <div style={{ color: '#8b949e', padding: '2rem', textAlign: 'center', border: '1px dashed #30363d', borderRadius: 6 }}>
          No active sessions. Start one from a repo with <code>orca agent tui --remote</code>.
        </div>
      )}

      {sessions !== null && sessions.length > 0 && (
        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.85rem' }}>
          <thead>
            <tr style={{ textAlign: 'left', color: '#8b949e', borderBottom: '1px solid #30363d' }}>
              <th style={{ padding: '6px 8px' }}>Session</th>
              <th style={{ padding: '6px 8px' }}>Status</th>
              <th style={{ padding: '6px 8px' }}>Repo</th>
              <th style={{ padding: '6px 8px' }}>Branch</th>
              <th style={{ padding: '6px 8px' }}>Model</th>
              <th style={{ padding: '6px 8px' }}>Created</th>
              <th style={{ padding: '6px 8px' }}>PR</th>
              <th style={{ padding: '6px 8px' }} />
            </tr>
          </thead>
          <tbody>
            {sessions.map((s) => (
              <tr key={s.id} style={{ borderBottom: '1px solid #21262d' }}>
                <td style={{ padding: '6px 8px' }}>
                  <Link to="/sessions/$sessionId" params={{ sessionId: s.id }} style={{ color: '#58a6ff', fontFamily: 'monospace' }}>
                    {s.id.slice(0, 12)}
                  </Link>
                </td>
                <td style={{ padding: '6px 8px' }}><SessionStatusBadge status={s.status} /></td>
                <td style={{ padding: '6px 8px' }}>{s.repoUrl.split('/').slice(-1)[0]}</td>
                <td style={{ padding: '6px 8px', fontFamily: 'monospace' }}>🌿 {s.branch}</td>
                <td style={{ padding: '6px 8px' }}>{s.model}</td>
                <td style={{ padding: '6px 8px', color: '#8b949e' }}>{new Date(s.createdAt).toLocaleString()}</td>
                <td style={{ padding: '6px 8px' }}>
                  {s.prUrl && <a href={s.prUrl} target="_blank" rel="noreferrer" style={{ color: '#58a6ff' }}>🔀 PR</a>}
                </td>
                <td style={{ padding: '6px 8px', textAlign: 'right' }}>
                  {SESSION_ACTIVE_STATUSES.has(s.status) && (
                    <button onClick={() => handleEnd(s.id)} disabled={endingId === s.id} style={{ fontSize: '0.75rem' }}>
                      {endingId === s.id ? 'Ending…' : 'End'}
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}
