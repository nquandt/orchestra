import { useEffect, useState } from 'react';
import { FolderOpen, Lock, Users } from 'lucide-react';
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
import {
  Alert,
  Badge,
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  Field,
  Select,
  Tooltip,
} from './ui';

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

const VISIBILITY: Record<Visibility, { label: string; help: string; Icon: typeof Lock }> = {
  private: {
    label: 'Private',
    help: 'Only you, plus anyone you share it with.',
    Icon: Lock,
  },
  team: {
    label: 'Team',
    help: 'Anyone on the owning team can read this transcript.',
    Icon: Users,
  },
  project: {
    label: 'Project',
    help: 'Anyone who can read the project can read this transcript.',
    Icon: FolderOpen,
  },
};

export function VisibilityBadge({ visibility }: { visibility: Visibility | undefined }) {
  // Absent means the server did not say. Show nothing rather than guessing a value that would
  // misrepresent who can read this.
  if (!visibility) return null;
  const { label, help, Icon } = VISIBILITY[visibility];
  return (
    <Tooltip content={help}>
      <Badge variant={visibility === 'private' ? 'outline' : 'warning'}>
        <Icon className="size-3" />
        {label}
      </Badge>
    </Tooltip>
  );
}

export function SessionSharingDialog({
  sessionId,
  visibility,
  open,
  onOpenChange,
  onVisibilityChange,
}: {
  sessionId: string;
  visibility: Visibility | undefined;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onVisibilityChange: (v: Visibility) => void;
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
    if (!open) return;
    reloadShares();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId, open]);

  // The people you can share with are your teammates. There is no tenant-wide principal directory,
  // and a share picker over one would be the wrong shape anyway — you share with colleagues.
  useEffect(() => {
    if (!open) return;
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
    return () => {
      cancelled = true;
    };
  }, [open]);

  const shared = new Set((shares ?? []).map((s) => s.principalId));
  const addable = candidates.filter(
    (c) => c.principalId !== myPrincipalId && !shared.has(c.principalId),
  );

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
          : e instanceof Error
            ? e.message
            : String(e),
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Share this session</DialogTitle>
          <DialogDescription>
            Only you can change this. Sharing a working transcript is deliberately not an
            administrative power, so a team admin cannot do it for you.
          </DialogDescription>
        </DialogHeader>

        <div className="flex flex-col gap-4">
          <Field
            label="Who can see this transcript"
            hint={VISIBILITY[visibility ?? 'private'].help}
          >
            <Select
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
              <option value="private">Private — only me and people I share with</option>
              <option value="team">Team — anyone on the owning team</option>
              <option value="project">Project — anyone who can read the project</option>
            </Select>
          </Field>

          <div className="flex flex-col gap-1.5">
            <span className="text-xs font-medium text-muted-foreground">Shared with</span>
            {shares === null ? (
              <p className="text-sm text-muted-foreground">Loading…</p>
            ) : shares.length === 0 ? (
              <p className="text-sm text-muted-foreground">Nobody yet.</p>
            ) : (
              <ul className="flex flex-col gap-1.5">
                {shares.map((s) => (
                  <li key={s.principalId} className="flex items-center gap-2 text-sm">
                    <span className="min-w-0 flex-1 truncate">{nameFor(s.principalId)}</span>
                    <Select
                      className="h-7 w-28 text-xs"
                      disabled={busy}
                      value={s.role}
                      onChange={(e) =>
                        run(() =>
                          shareSession(sessionId, s.principalId, e.target.value as ShareRole),
                        )
                      }
                    >
                      {/* viewer reads; collaborator may also steer — and needs project read, which the
                          server re-checks at every use, not just here. */}
                      <option value="viewer">can view</option>
                      <option value="collaborator">can steer</option>
                    </Select>
                    <Button
                      size="sm"
                      variant="ghost"
                      className="text-destructive"
                      disabled={busy}
                      title="Revoke access"
                      onClick={() => run(() => revokeSessionShare(sessionId, s.principalId))}
                    >
                      Remove
                    </Button>
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div className="flex flex-col gap-1.5">
            <span className="text-xs font-medium text-muted-foreground">
              Add someone from your team
            </span>
            {addable.length === 0 ? (
              <p className="text-sm text-muted-foreground">No one else to add.</p>
            ) : (
              <div className="flex flex-wrap items-center gap-2">
                <Select
                  className="w-28 text-xs"
                  disabled={busy}
                  value={addRole}
                  onChange={(e) => setAddRole(e.target.value as ShareRole)}
                >
                  <option value="viewer">can view</option>
                  <option value="collaborator">can steer</option>
                </Select>
                <Select
                  className="min-w-52 flex-1"
                  disabled={busy}
                  defaultValue=""
                  onChange={(e) => {
                    const principalId = e.target.value;
                    if (!principalId) return;
                    e.target.value = '';
                    run(() => shareSession(sessionId, principalId, addRole));
                  }}
                >
                  <option value="" disabled>
                    {busy ? 'Working…' : 'Select a person…'}
                  </option>
                  {addable.map((c) => (
                    <option key={c.principalId} value={c.principalId}>
                      {c.displayName}
                      {c.email ? ` (${c.email})` : ''}
                    </option>
                  ))}
                </Select>
              </div>
            )}
          </div>

          {error && <Alert onDismiss={() => setError(null)}>{error}</Alert>}
        </div>
      </DialogContent>
    </Dialog>
  );
}
