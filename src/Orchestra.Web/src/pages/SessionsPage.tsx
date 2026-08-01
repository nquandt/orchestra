import { useState } from 'react';
import { Link } from '@tanstack/react-router';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ExternalLink, MessagesSquare, Plus } from 'lucide-react';
import { endSession } from '../services/api';
import { SESSION_ACTIVE_STATUSES, SessionStatusBadge } from '../components/SessionStatus';
import { qk, useSessions } from '../hooks/queries';
import {
  Alert,
  Button,
  EmptyState,
  LoadingState,
  PageHeader,
  Table,
  TBody,
  TD,
  TH,
  THead,
  TR,
} from '../components/ui';

export function SessionsPage() {
  const queryClient = useQueryClient();
  const { data: sessions, error, isLoading } = useSessions();
  const [confirmEnd, setConfirmEnd] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const end = useMutation({
    mutationFn: endSession,
    onSuccess: () => {
      setConfirmEnd(null);
      setActionError(null);
      queryClient.invalidateQueries({ queryKey: qk.sessions });
    },
    onError: (err: Error) => setActionError(err.message),
  });

  return (
    <>
      <PageHeader
        title="Sessions"
        description="Interactive agent sessions running on cloud sandboxes"
        actions={
          <Button asChild>
            <Link to="/sessions/new">
              <Plus />
              New session
            </Link>
          </Button>
        }
      />

      {error && (
        <Alert className="mb-4" title="Could not load sessions">
          {error.message}
        </Alert>
      )}
      {actionError && (
        <Alert className="mb-4" onDismiss={() => setActionError(null)}>
          {actionError}
        </Alert>
      )}

      {isLoading && <LoadingState label="Loading sessions…" />}

      {sessions?.length === 0 && (
        <EmptyState
          icon={<MessagesSquare />}
          title="No sessions yet"
          description={
            <>
              Start one from the portal, or from a repo with{' '}
              <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-foreground">
                orca agent tui --remote
              </code>
              .
            </>
          }
          action={
            <Button asChild variant="outline">
              <Link to="/sessions/new">
                <Plus />
                New session
              </Link>
            </Button>
          }
        />
      )}

      {!!sessions?.length && (
        <Table>
          <THead>
            <TR className="hover:bg-transparent">
              <TH>Session</TH>
              <TH>Status</TH>
              <TH>Repo</TH>
              <TH>Branch</TH>
              <TH>Model</TH>
              <TH>Created</TH>
              <TH>PR</TH>
              <TH className="text-right">Actions</TH>
            </TR>
          </THead>
          <TBody>
            {sessions.map((s) => {
              const ending = end.isPending && confirmEnd === s.id;
              return (
                <TR key={s.id}>
                  <TD>
                    <Link
                      to="/sessions/$sessionId"
                      params={{ sessionId: s.id }}
                      className="font-mono text-primary hover:underline"
                    >
                      {s.id.slice(0, 12)}
                    </Link>
                  </TD>
                  <TD>
                    <SessionStatusBadge status={s.status} />
                  </TD>
                  <TD className="text-muted-foreground">
                    {s.repoUrl ? s.repoUrl.split('/').slice(-1)[0] : 'chat-only'}
                  </TD>
                  <TD className="font-mono text-xs text-muted-foreground">{s.branch || '—'}</TD>
                  <TD className="text-muted-foreground">{s.model}</TD>
                  <TD className="whitespace-nowrap text-xs text-muted-foreground">
                    {new Date(s.createdAt).toLocaleString()}
                  </TD>
                  <TD>
                    {s.prUrl && (
                      <a
                        href={s.prUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1 text-primary hover:underline"
                      >
                        <ExternalLink className="size-3.5" />
                        PR
                      </a>
                    )}
                  </TD>
                  <TD className="text-right">
                    {/* The list endpoint does not resolve per-row `access`, so this is
                        offered on any active session and the API is the authority —
                        it 403s a session you may only read. The detail page, which
                        does have `access`, gates the same action properly. */}
                    {SESSION_ACTIVE_STATUSES.has(s.status) &&
                      (confirmEnd === s.id ? (
                        <span className="inline-flex items-center gap-1">
                          <Button
                            size="sm"
                            variant="destructive"
                            disabled={ending}
                            onClick={() => end.mutate(s.id)}
                          >
                            {ending ? 'Ending…' : 'Confirm'}
                          </Button>
                          <Button size="sm" variant="ghost" onClick={() => setConfirmEnd(null)}>
                            Cancel
                          </Button>
                        </span>
                      ) : (
                        <Button size="sm" variant="outline" onClick={() => setConfirmEnd(s.id)}>
                          End
                        </Button>
                      ))}
                  </TD>
                </TR>
              );
            })}
          </TBody>
        </Table>
      )}
    </>
  );
}
