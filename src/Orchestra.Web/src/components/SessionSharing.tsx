import { useEffect, useState } from 'react';
import {
  ApiError,
  fetchMe,
  fetchSessionShares,
  fetchTeamMembers,
  fetchTeams,
  revokeSessionShare,
  setSessionVisibility,
  shareSession,
  type SessionShare,
  type ShareRole,
  type TeamMember,
  type Visibility,
} from '../services/api';

/**
 * Makes access-control phases 1–6 visible on a session: who can see this transcript, and who has
 * been given explicit access to it.
 *
 * Two rules from the server shape this UI and are worth stating, because the component would be
 * wrong in a subtle way without them:
 *
 * 1. **Visibility and sharing are creator-only.** A remote session is a person's working transcript,
 *    and the authority to expose it is deliberately not administrative — a team admin cannot share
 *    your session (ADR-18, rejected alternatives). So everything here is gated on `access === 'own'`
 *    and the badge is read-only for everyone else.
 * 2. **The share list itself is creator-only.** `GET /shares` returns 403 to a non-owner, so this
 *    never fetches it unless the caller owns the session — otherwise every viewer would generate a
 *    403 on open.
 */

const VISIBILITY_LABEL: Record<Visibility, string> = {
  private: '🔒 Private',
  team: '👥 Team',
  project: '📁 Project',
};

const VISIBILITY_HELP: Record<Visibility, string> = {
  private: 'Only you, plus anyone you share it with.',
  team: 'Anyone on the owning team can read this transcript.',
  project: 'Anyone who can read the project can read this transcript.',
};

export function VisibilityBadge({ visibility }: { visibility: Visibility | undefined }) {
  // Absent means the server did not say. Show nothing rather than guessing a value that would
  // misrepresent who can read this.
  if (!visibility) return null;
  return (
    <span
      title={VISIBILITY_HELP[visibility]}
      style={{
        fontSize: '0.75rem',
        color: visibility === 'private' ? '#8b949e' : '#d29922',
        border: '1px solid #30363d',
        borderRadius: 999,
        padding: '1px 8px',
        whiteSpace: 'nowrap',
      }}
    >
      {VISIBILITY_LABEL[visibility]}
    </span>
  );
}

export function SessionSharingPanel({
  sessionId,
  visibility,
  onVisibilityChange,
  onClose,
}: {
  sessionId: string;
  visibility: Visibility | undefined;
  onVisibilityChange: (v: Visibility) => void;
  onClose: () => void;
}) {
  const [shares, setShares] = useState<SessionShare[] | null>(null);
  const [candidates, setCandidates] = useState<TeamMember[]>([]);
  const [myPrincipalId, setMyPrincipalId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [addRole, setAddRole] = useState<ShareRole>('viewer');

  const reloadShares = () =>
    fetchSessionShares(sessionId)
      .then(setShares)
      .catch((e) => setError(e instanceof Error ? e.message : String(e)));

  useEffect(() => {
    reloadShares();
  }, [sessionId]);

  // The people you can share with are your teammates. There is no tenant-wide principal directory,
  // and a share picker over one would be the wrong shape anyway — you share with colleagues.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const me = await fetchMe();
        if (cancelled) return;
        setMyPrincipalId(me.principalId);
        const teams = me.teams.length > 0 ? me.teams : await fetchTeams();
        const lists = await Promise.all(
          teams.map((t) => fetchTeamMembers(t.id).catch(() => [] as TeamMember[])),
        );
        if (cancelled) return;
        // Deduplicate: one person can be on several teams. Agents are excluded — a share conveys
        // human transcript access, and an agent's reach comes from grants, not shares.
        const seen = new Map<string, TeamMember>();
        for (const m of lists.flat()) {
          if (m.kind !== 'user') continue;
          if (!seen.has(m.principalId)) seen.set(m.principalId, m);
        }
        setCandidates([...seen.values()]);
      } catch {
        // A failed picker is not a failed panel — visibility and the existing share list still work.
      }
    })();
    return () => { cancelled = true; };
  }, []);

  const shared = new Set((shares ?? []).map((s) => s.principalId));
  const addable = candidates.filter((c) => c.principalId !== myPrincipalId && !shared.has(c.principalId));

  const nameFor = (principalId: string) =>
    candidates.find((c) => c.principalId === principalId)?.displayName ?? principalId;

  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
      await reloadShares();
    } catch (e) {
      setError(
        e instanceof ApiError && e.isForbidden
          ? `Not allowed: ${e.message}`
          : e instanceof Error ? e.message : String(e),
      );
    } finally {
      setBusy(false);
    }
  };

  const label: React.CSSProperties = { fontSize: '0.75rem', color: '#8b949e', display: 'block', marginBottom: 4 };
  const control: React.CSSProperties = {
    backgroundColor: '#161b22', color: '#c9d1d9', border: '1px solid #30363d',
    borderRadius: 4, padding: '4px 6px', fontSize: '0.8rem',
  };

  return (
    <div
      style={{
        border: '1px solid #30363d', borderRadius: 6, backgroundColor: '#0d1117',
        padding: '0.75rem', marginTop: '0.5rem', display: 'flex', flexDirection: 'column', gap: '0.75rem',
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center' }}>
        <strong style={{ fontSize: '0.85rem' }}>Sharing</strong>
        <button onClick={onClose} style={{ marginLeft: 'auto', fontSize: '0.75rem' }}>✕ Close</button>
      </div>

      <div>
        <label style={label}>Who can see this transcript</label>
        <select
          style={control}
          disabled={busy}
          value={visibility ?? 'private'}
          onChange={(e) => {
            const next = e.target.value as Visibility;
            run(async () => {
              await setSessionVisibility(sessionId, next);
              onVisibilityChange(next);
            });
          }}
        >
          <option value="private">🔒 Private — only me and people I share with</option>
          <option value="team">👥 Team — anyone on the owning team</option>
          <option value="project">📁 Project — anyone who can read the project</option>
        </select>
        <div style={{ fontSize: '0.7rem', color: '#6e7681', marginTop: 4 }}>
          {VISIBILITY_HELP[visibility ?? 'private']}
        </div>
      </div>

      <div>
        <label style={label}>Shared with</label>
        {shares === null ? (
          <div style={{ fontSize: '0.8rem', color: '#6e7681' }}>Loading…</div>
        ) : shares.length === 0 ? (
          <div style={{ fontSize: '0.8rem', color: '#6e7681' }}>Nobody yet.</div>
        ) : (
          <ul style={{ listStyle: 'none', padding: 0, margin: 0, display: 'flex', flexDirection: 'column', gap: 4 }}>
            {shares.map((s) => (
              <li key={s.principalId} style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', fontSize: '0.8rem' }}>
                <span>{nameFor(s.principalId)}</span>
                <select
                  style={{ ...control, padding: '1px 4px' }}
                  disabled={busy}
                  value={s.role}
                  onChange={(e) => run(() => shareSession(sessionId, s.principalId, e.target.value as ShareRole))}
                >
                  {/* viewer reads; collaborator may also steer — and needs project read, which the
                      server re-checks at every use, not just here. */}
                  <option value="viewer">can view</option>
                  <option value="collaborator">can steer</option>
                </select>
                <button
                  onClick={() => run(() => revokeSessionShare(sessionId, s.principalId))}
                  disabled={busy}
                  style={{ fontSize: '0.7rem' }}
                  title="Revoke access"
                >
                  Remove
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>

      <div>
        <label style={label}>Add someone from your team</label>
        {addable.length === 0 ? (
          <div style={{ fontSize: '0.8rem', color: '#6e7681' }}>
            No one else to add.
          </div>
        ) : (
          <div style={{ display: 'flex', gap: '0.35rem', alignItems: 'center', flexWrap: 'wrap' }}>
            <select style={control} disabled={busy} value={addRole} onChange={(e) => setAddRole(e.target.value as ShareRole)}>
              <option value="viewer">can view</option>
              <option value="collaborator">can steer</option>
            </select>
            <select
              style={control}
              disabled={busy}
              defaultValue=""
              onChange={(e) => {
                const principalId = e.target.value;
                if (!principalId) return;
                e.target.value = '';
                run(() => shareSession(sessionId, principalId, addRole));
              }}
            >
              <option value="" disabled>{busy ? 'Working…' : 'Select a person…'}</option>
              {addable.map((c) => (
                <option key={c.principalId} value={c.principalId}>
                  {c.displayName}{c.email ? ` (${c.email})` : ''}
                </option>
              ))}
            </select>
          </div>
        )}
      </div>

      {error && <div style={{ color: '#f85149', fontSize: '0.75rem' }}>{error}</div>}
    </div>
  );
}
