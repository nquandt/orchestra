import { useState } from 'react';
import { getLocalDevSubject, setLocalDevSubject } from './msalConfig';
import { cn } from '../lib/cn';
import { Alert, Button, Input } from '../components/ui';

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
    <div className="flex min-h-dvh items-center justify-center bg-background p-4 text-foreground">
      <div className="w-full max-w-lg">
        <h1 className="flex items-center gap-2 text-lg font-semibold">
          <span>🎵</span> Orchestra — local sign-in
        </h1>

        <Alert tone="warning" className="my-3" title="Development only">
          This API is running header authentication, so anyone who can reach it can act as any
          subject. It is refused outside Development and never enabled in a deployment.
        </Alert>

        {current && (
          <p className="text-sm text-muted-foreground">
            Currently signed in as{' '}
            <code className="rounded bg-muted px-1 py-0.5 font-mono text-foreground">{current}</code>.
            Pick another to switch.
          </p>
        )}

        <p className="mt-1 text-sm text-muted-foreground">
          Sign in as one of the seeded people. To see the access-control rules actually working, be
          two of them at once — open a second browser profile or a private window.
        </p>

        <div className="my-3 flex flex-col gap-1.5">
          {SEEDED.map((p) => (
            <button
              key={p.subject}
              onClick={() => signIn(p.subject)}
              className={cn(
                'rounded-lg border bg-card px-3 py-2 text-left transition-colors hover:border-ring/60',
                p.subject === current ? 'border-primary' : 'border-border',
              )}
            >
              <div className="text-sm font-semibold">{p.name}</div>
              <div className="text-xs text-muted-foreground">
                <code className="font-mono">{p.subject}</code> — {p.note}
              </div>
            </button>
          ))}
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (custom.trim()) signIn(custom.trim());
          }}
          className="flex gap-2"
        >
          <Input
            value={custom}
            onChange={(e) => setCustom(e.target.value)}
            placeholder="…or any other subject (creates a new person)"
          />
          <Button type="submit" disabled={!custom.trim()}>
            Sign in
          </Button>
        </form>
        <p className="mt-2 text-xs text-muted-foreground/80">
          An unrecognised subject is provisioned on first request and joins the default team as a
          plain member.
        </p>
      </div>
    </div>
  );
}
