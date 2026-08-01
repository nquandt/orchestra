import { useState } from 'react';
import { getLocalDevSubject, setLocalDevSubject } from './msalConfig';

/**
 * Sign-in for the local stack, standing in for the Entra redirect.
 *
 * <p>This is the client half of the API's Development-only header seam (LocalDevAuthGate, debt D-6).
 * It is only ever rendered when <code>/api/auth/config</code> reports <code>localDevAuth</code>, which
 * the server gates on Development <em>and</em> an explicit flag. It grants no authority of its own —
 * it supplies an identity-provider subject, and JIT provisioning, tenant resolution, team membership
 * and every read predicate then run exactly as they do for a real token.</p>
 *
 * <p>The seeded subjects are offered as one-click buttons because the point of the local stack is to
 * demonstrate rules that need <em>two different people</em> — a private session is only visibly
 * private when someone else is refused it. Use two browser profiles, or one normal and one private
 * window, to be two people at once.</p>
 */

const SEEDED = [
  { subject: 'local-owner', name: 'Local Owner', note: 'owns the default team — can read the audit log' },
  { subject: 'local-admin', name: 'Local Admin', note: 'team admin — can manage membership' },
  { subject: 'local-member', name: 'Local Member', note: 'plain member — no admin rights' },
  { subject: 'local-outsider', name: 'Local Outsider', note: 'on NO team — the control case' },
];

export function LocalDevSignIn() {
  const [custom, setCustom] = useState('');
  const current = getLocalDevSubject();

  // A full reload, not a router navigation: the whole app reads identity at bootstrap, and half of it
  // caches per-principal data. Reloading is the honest way to become a different person.
  const signIn = (subject: string) => {
    setLocalDevSubject(subject);
    window.location.reload();
  };

  return (
    <div style={{
      minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center',
      fontFamily: 'sans-serif', color: '#c9d1d9', backgroundColor: '#0d1117', padding: '1rem',
    }}>
      <div style={{ maxWidth: 520, width: '100%' }}>
        <h1 style={{ fontSize: '1.15rem', display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
          <span>🎵</span> Orchestra — local sign-in
        </h1>

        <div style={{
          border: '1px solid #9e6a03', backgroundColor: '#2d2000', color: '#d29922',
          borderRadius: 6, padding: '0.6rem 0.75rem', fontSize: '0.8rem', margin: '0.75rem 0',
        }}>
          <strong>Development only.</strong> This API is running header authentication, so anyone who
          can reach it can act as any subject. It is refused outside Development and never enabled in
          a deployment.
        </div>

        {current && (
          <p style={{ fontSize: '0.8rem', color: '#8b949e' }}>
            Currently signed in as <code style={{ color: '#58a6ff' }}>{current}</code>. Pick another to switch.
          </p>
        )}

        <p style={{ fontSize: '0.8rem', color: '#8b949e' }}>
          Sign in as one of the seeded people. To see the access-control rules actually working, be two
          of them at once — open a second browser profile or a private window.
        </p>

        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.4rem', margin: '0.75rem 0' }}>
          {SEEDED.map((p) => (
            <button
              key={p.subject}
              onClick={() => signIn(p.subject)}
              style={{
                textAlign: 'left', padding: '0.5rem 0.75rem', borderRadius: 6,
                border: `1px solid ${p.subject === current ? '#1f6feb' : '#30363d'}`,
                backgroundColor: '#161b22', color: '#c9d1d9', cursor: 'pointer',
              }}
            >
              <div style={{ fontWeight: 600, fontSize: '0.85rem' }}>{p.name}</div>
              <div style={{ fontSize: '0.72rem', color: '#8b949e' }}>
                <code>{p.subject}</code> — {p.note}
              </div>
            </button>
          ))}
        </div>

        <form
          onSubmit={(e) => { e.preventDefault(); if (custom.trim()) signIn(custom.trim()); }}
          style={{ display: 'flex', gap: '0.4rem' }}
        >
          <input
            value={custom}
            onChange={(e) => setCustom(e.target.value)}
            placeholder="…or any other subject (creates a new person)"
            style={{
              flex: 1, padding: '0.45rem', borderRadius: 6, border: '1px solid #30363d',
              backgroundColor: '#161b22', color: '#c9d1d9', fontSize: '0.8rem',
            }}
          />
          <button type="submit" disabled={!custom.trim()} style={{ backgroundColor: '#1f6feb' }}>
            Sign in
          </button>
        </form>
        <div style={{ fontSize: '0.7rem', color: '#6e7681', marginTop: '0.4rem' }}>
          An unrecognised subject is provisioned on first request and joins the default team as a
          plain member.
        </div>
      </div>
    </div>
  );
}
