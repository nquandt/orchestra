import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { getRouteApi } from '@tanstack/react-router';
import { useQueryClient } from '@tanstack/react-query';
import {
  createEmptyTranscript,
  createRemoteSession,
  type RemoteSession,
  type TranscriptState,
} from '@orchestra/agent-client/remote';
import { Bot, Calendar, FolderTree, GitBranch, GitPullRequest, Loader2, MessageSquare, Package, Plus, Share2, Square, UploadCloud } from 'lucide-react';
import { getAccessToken, localDevAuthHeaders } from '../auth/msalConfig';
import {
  addSessionRepo,
  buildFromPlan,
  canSteer,
  pushSessionBranch,
  setSessionMode,
  isOwner,
  type AgentMode,
  type Repo,
  type Session,
  type Visibility,
} from '../services/api';
import { qk, useRepos, useSession } from '../hooks/queries';
import { Thread } from '../components/transcript/Thread';
import { SESSION_ACTIVE_STATUSES, SessionStatusBadge } from '../components/SessionStatus';
import { SessionSharingDialog, VisibilityBadge } from '../components/SessionSharing';
import { AccessErrorState } from './RouteStatus';
import { useSessionFs } from '../hooks/useSessionFs';
import { useSessionPlan } from '../hooks/useSessionPlan';
import {
  Alert,
  Badge,
  Button,
  ConfirmDialog,
  LoadingState,
  Select,
  Tooltip,
} from '../components/ui';

const routeApi = getRouteApi('/sessions/$sessionId');

/**
 * The file explorer, split out of this page's chunk.
 *
 * `@pierre/diffs` carries shiki and its full language set, which is most of a
 * megabyte before compression — statically imported it took SessionView's chunk
 * from 14 kB to 650 kB, on the one page people reach by deep link. The panel is
 * opt-in and off by default, so almost nobody should pay for it on load; a
 * static import would have charged everyone.
 */
const SessionFiles = lazy(() =>
  import('../components/files/SessionFiles').then((m) => ({ default: m.SessionFiles })),
);

/** Route entry point — the router owns the param, the view owns the id. */
export function SessionViewRoute() {
  const { sessionId } = routeApi.useParams();
  // Keyed so switching sessions tears the whole view down rather than trying to
  // reconcile one live SSE attachment into another.
  return <SessionView key={sessionId} sessionId={sessionId} />;
}

/**
 * Session detail: attach to a remote session (event-log rehydration, then live
 * SSE) via the same RemoteSession client the TUI uses, and drive it — send
 * follow-ups, create the PR, end it. Closing the page detaches; the session
 * keeps running on its sandbox (spec/openspecs/web-portal-agent.md).
 *
 * ## The access rules this page has to express
 *
 * Controls are gated on `session.access` (`read | steer | own`), via `canSteer()`
 * and `isOwner()`. The server refuses every one of these to a viewer anyway, so
 * this is not the enforcement — it is about never presenting a control whose only
 * possible outcome is a refusal. Concretely, a viewer must not be offered
 * **Share**, **Create Pull Request**, **End session**, **Add repo**, or an
 * enabled composer.
 *
 * Nothing fails loudly if one of those gates is dropped in a refactor. The button
 * appears, the user clicks it, the API 403s, and the only symptom is a confused
 * colleague — which is why each gate below says which access level it needs
 * rather than just testing a boolean.
 */
function SessionView({ sessionId }: { sessionId: string }) {
  const queryClient = useQueryClient();
  const [transcript, setTranscript] = useState<TranscriptState>(createEmptyTranscript);
  const [connectError, setConnectError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [creatingPr, setCreatingPr] = useState(false);
  const [ending, setEnding] = useState(false);
  const [pushing, setPushing] = useState(false);
  const [confirmEnd, setConfirmEnd] = useState(false);
  const [showLogs, setShowLogs] = useState(
    () => localStorage.getItem('orchestra.showWorkerLogs') !== 'false',
  );
  const [showAddRepo, setShowAddRepo] = useState(false);
  const [addingRepo, setAddingRepo] = useState(false);
  const [showSharing, setShowSharing] = useState(false);
  const [showFiles, setShowFiles] = useState(
    () => localStorage.getItem('orchestra.showSessionFiles') === 'true',
  );
  const sessionRef = useRef<RemoteSession | null>(null);

  const fs = useSessionFs(sessionId);
  const plan = useSessionPlan();

  const { data: meta, isLoading, error } = useSession(sessionId);
  const { data: repos } = useRepos();

  useEffect(() => {
    const session = createRemoteSession({
      apiUrl: '', // same-origin
      jobId: sessionId,
      origin: 'web',
      token: async () => {
        try {
          return await getAccessToken();
        } catch {
          return undefined;
        }
      },
      // Local-dev identity for the SSE stream and the follow-up calls. Empty in every deployed
      // environment, and never able to displace a bearer token. Dropping this header here — and
      // it is easy to drop, because api.ts has its own copy — makes the transcript silently stop
      // loading on the local stack while every other request keeps working.
      headers: async () => localDevAuthHeaders(),
      // The file explorer's traffic shares this stream: `fs_result` replies to
      // its requests, and the per-turn `fs_changes` summaries. Neither maps to a
      // transcript event, so `onEvent` never sees them.
      // The plan panel joins the same split for the same reason: `harness.plan` is
      // replace-on-update panel state, so reducing it into the append-only transcript
      // would show every revision instead of the current one.
      onRawEvent: (record) => {
        fs.deliver(record);
        plan.deliver(record);
      },
    });
    sessionRef.current = session;
    const unsubscribe = session.subscribe(() => setTranscript(session.getTranscript()));
    session
      .start()
      .then(() => setTranscript(session.getTranscript()))
      .catch((err) => setConnectError(err instanceof Error ? err.message : String(err)));
    return () => {
      unsubscribe();
      session.dispose(); // detach — never ends the session
      sessionRef.current = null;
    };
    // `fs.deliver` and `plan.deliver` are stable callbacks with no dependencies of their
    // own, so listing them here does not cause the session to be rebuilt — it just makes
    // the dependencies honest rather than hiding them behind a ref.
  }, [sessionId, fs.deliver, plan.deliver]);

  const patchMeta = (patch: Partial<Session>) =>
    queryClient.setQueryData<Session | null>(qk.session(sessionId), (prev) =>
      prev ? { ...prev, ...patch } : prev,
    );

  const active = !!meta && SESSION_ACTIVE_STATUSES.has(meta.status);
  const maySteer = canSteer(meta);
  const owner = isOwner(meta);
  const hasRepo = !!meta?.repoUrl;

  /**
   * Why the composer is unavailable, in the user's terms.
   *
   * "Running" is a *lifecycle* status — the sandbox exists — and it turns green well before the
   * agent can accept a message. Meanwhile the composer is disabled by `isRunning`, which is a
   * *turn* state. Two different clocks, one green badge, and a text box that silently refuses
   * input: the previous UI gave no way to tell "still starting" from "the agent is thinking" from
   * "you are a viewer", so a perfectly healthy session looked broken.
   */
  const phase: 'ended' | 'viewer' | 'preparing' | 'starting' | 'working' | 'needs_human' | 'ready' =
    !meta ? 'preparing'
    : !maySteer ? 'viewer'
    : !active ? 'ended'
    : meta.status === 'Queued' || meta.status === 'Provisioning' ? 'preparing'
    : transcript.status === 'needs_human' ? 'needs_human'
    // Running with nothing said yet means the worker has not attached — the sandbox is up but the
    // agent is not listening. Distinguishing this from a turn in progress is the whole point.
    : transcript.status === 'running'
      ? (transcript.messages.some((m) => m.role === 'assistant' || m.role === 'user') ? 'working' : 'starting')
      : 'ready';

  const busy = phase === 'preparing' || phase === 'starting' || phase === 'working';

  // Registry repos not already in the session — candidates for mid-session add.
  const sessionRepoUrls = new Set([
    ...(meta?.repoUrl ? [meta.repoUrl.toLowerCase()] : []),
    ...(meta?.repos ?? []).map((r) => r.url.toLowerCase()),
  ]);
  const addableRepos = (repos ?? []).filter(
    (r: Repo) => !sessionRepoUrls.has(r.url.toLowerCase()),
  );

  const handleAddRepo = async (repoId: string) => {
    setAddingRepo(true);
    setActionError(null);
    try {
      const updated = await addSessionRepo(sessionId, repoId);
      queryClient.setQueryData(qk.session(sessionId), updated);
      setShowAddRepo(false);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Failed to add repo');
    } finally {
      setAddingRepo(false);
    }
  };

  const handleSend = async (text: string) => {
    setActionError(null);
    try {
      await sessionRef.current?.submitFollowUp(text);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Failed to send message');
    }
  };

  /**
   * Switch modes.
   *
   * No optimistic local state: the switcher reads its value from `harness.mode_changed`
   * on the transcript stream, so the control only moves once the sandbox has actually
   * applied the change. Showing the new mode before the agent has it would be a lie in
   * exactly the case that matters — a session whose sandbox is gone.
   */
  const handleModeChange = async (mode: AgentMode) => {
    setActionError(null);
    try {
      await setSessionMode(sessionId, mode);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Failed to switch mode');
    }
  };

  /**
   * "Build": act on the published plan without a new session. `fresh` resets rolling
   * memory so the model's next request is just the plan ("Build"); without it, the
   * plan becomes the next turn in the full ongoing conversation ("Build (keep context)").
   */
  const handleBuildFromPlan = async ({ fresh }: { fresh: boolean }) => {
    if (!plan.entries || plan.entries.length === 0) return;
    setActionError(null);
    try {
      await buildFromPlan(sessionId, plan.entries, fresh);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Failed to build from plan');
    }
  };

  const handleCreatePr = async () => {
    if (meta?.prUrl) {
      window.open(meta.prUrl, '_blank');
      return;
    }
    if (!sessionRef.current) return;
    setCreatingPr(true);
    setActionError(null);
    try {
      const result = await sessionRef.current.createPullRequest();
      if (result.url) {
        patchMeta({ prUrl: result.url });
        window.open(result.url, '_blank');
      }
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Failed to create pull request');
    } finally {
      setCreatingPr(false);
    }
  };

  const handleEnd = async () => {
    setEnding(true);
    setActionError(null);
    try {
      await sessionRef.current?.abort();
      setConfirmEnd(false);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Failed to end session');
    } finally {
      setEnding(false);
    }
  };

  const handlePushBranch = async () => {
    setPushing(true);
    setActionError(null);
    try {
      await pushSessionBranch(sessionId);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Failed to push branch');
    } finally {
      setPushing(false);
    }
  };

  const toggleLogs = () => {
    setShowLogs((prev) => {
      localStorage.setItem('orchestra.showWorkerLogs', String(!prev));
      return !prev;
    });
  };

  if (isLoading && !meta) return <LoadingState label="Loading session…" />;

  // `useSession` resolves to null for 404. That is "not readable, and the API
  // declines to say whether it exists" — so this must read as *not found* and
  // must not mention permission. See RouteStatus.AccessErrorState.
  if (error || meta === null) {
    return (
      <AccessErrorState
        error={error}
        kind="session"
        notFoundHint="If you followed a link to an autonomous job rather than an interactive session, look under Jobs — the two use the same kind of id."
      />
    );
  }

  return (
    <div className="flex h-full flex-col">
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border pb-2">
        <h1 className="font-mono text-sm font-semibold">{sessionId.slice(0, 12)}</h1>
        {meta && <SessionStatusBadge status={meta.status} />}
        {/* The lifecycle badge goes green as soon as the sandbox exists, which is earlier than the
            agent can take a message. Without this the only symptom of "not ready yet" is a text box
            that refuses to work. */}
        {busy && (
          <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
            <Loader2 className="size-3.5 animate-spin" />
            {phase === 'preparing'
              ? 'Preparing sandbox…'
              : phase === 'starting'
                ? 'Connecting agent…'
                : 'Agent working…'}
          </span>
        )}
        {meta && <VisibilityBadge visibility={meta.visibility} />}
        {/* `read-only` is the viewer's cue that the missing controls below are
            missing on purpose rather than broken. */}
        {meta && !maySteer && (
          <Tooltip content="You were shared this session as a viewer.">
            <Badge variant="outline">read-only</Badge>
          </Tooltip>
        )}
        {transcript.status === 'needs_human' && (
          <Badge variant="warning" className="font-bold">
            Agent needs input ↓
          </Badge>
        )}

        <div className="ml-auto flex flex-wrap items-center gap-2">
          <label className="flex cursor-pointer select-none items-center gap-1.5 text-xs text-muted-foreground">
            <input type="checkbox" checked={showLogs} onChange={toggleLogs} />
            Worker logs
          </label>

          {/* own — creator-only: sharing a person's working transcript is deliberately
              not an administrative power, so a team admin sees no button here either. */}
          {owner && (
            <Button size="sm" variant="outline" onClick={() => setShowSharing(true)}>
              <Share2 />
              Share
            </Button>
          )}

          {/* steer — opening a PR writes to the repo. */}
          {meta?.repoUrl && maySteer && (
            <Button size="sm" variant="success" onClick={handleCreatePr} disabled={creatingPr}>
              <GitPullRequest />
              {creatingPr ? 'Creating PR…' : meta?.prUrl ? 'View Pull Request' : 'Create Pull Request'}
            </Button>
          )}

          {/* read — a viewer can still follow an existing PR link, they just cannot open one. */}
          {meta?.prUrl && !maySteer && (
            <Button size="sm" variant="outline" asChild>
              <a href={meta.prUrl} target="_blank" rel="noreferrer">
                <GitPullRequest />
                View Pull Request
              </a>
            </Button>
          )}

          {/* steer — pushing writes to a real remote under the session's credential.
              Sessions do not push on their own unless the deployment opts in, so this is how
              work leaves the sandbox before it is deleted. */}
          {active && maySteer && meta?.repoUrl && (
            <Button size="sm" variant="outline" onClick={handlePushBranch} disabled={pushing}>
              <UploadCloud />
              {pushing ? 'Pushing…' : 'Push branch'}
            </Button>
          )}

          {/* steer — ending someone's session is a write. */}
          {active && maySteer && (
            <Button size="sm" variant="outline" onClick={() => setConfirmEnd(true)}>
              <Square />
              End session
            </Button>
          )}
        </div>
      </div>

      {meta && (
        <div className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-1 py-2 text-xs text-muted-foreground">
          {meta.repos && meta.repos.length > 0 ? (
            meta.repos.map((r) => (
              <span key={r.name} className="inline-flex items-center gap-1">
                <Package className="size-3.5" />
                {r.name}
                {r.prUrl && (
                  <>
                    ·
                    <a
                      href={r.prUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="text-primary hover:underline"
                    >
                      PR
                    </a>
                  </>
                )}
              </span>
            ))
          ) : meta.repoUrl ? (
            <span className="inline-flex items-center gap-1">
              <Package className="size-3.5" />
              {meta.repoUrl.split('/').slice(-1)[0]}
            </span>
          ) : (
            <span className="inline-flex items-center gap-1">
              <MessageSquare className="size-3.5" />
              chat-only (no repo)
            </span>
          )}
          {meta.branch && (
            <span className="inline-flex items-center gap-1 font-mono">
              <GitBranch className="size-3.5" />
              {meta.branch}
            </span>
          )}
          <span className="inline-flex items-center gap-1">
            <Bot className="size-3.5" />
            {transcript.model || meta.model}
          </span>
          {/* Only when it is not the default. A session running a non-default agent must
              say so — otherwise a transcript that behaves differently has no visible
              explanation — but labelling every ordinary session "orca" is noise. */}
          {meta.harness && meta.harness !== 'orca' && (
            <Tooltip content="This session runs a non-default agent harness">
              <span className="inline-flex cursor-help items-center gap-1 font-mono">
                <Package className="size-3.5" />
                {meta.harness}
              </span>
            </Tooltip>
          )}
          <span className="inline-flex items-center gap-1">
            <Calendar className="size-3.5" />
            {new Date(meta.createdAt).toLocaleString()}
          </span>
          {transcript.contextUsage && (
            <Tooltip
              content={`${transcript.contextUsage.estimatedTokens.toLocaleString()} of ${transcript.contextUsage.contextWindow.toLocaleString()} tokens, ${transcript.contextUsage.recentIncludedCount} recent messages included`}
            >
              <span className="cursor-help">
                context{' '}
                {Math.round(
                  (transcript.contextUsage.estimatedTokens /
                    Math.max(1, transcript.contextUsage.contextWindow)) *
                    100,
                )}
                %
              </span>
            </Tooltip>
          )}

          {/* steer — the server checks CanSteer on POST /repos, so a viewer must not
              be offered this: the button could only ever produce a 403. */}
          {hasRepo &&
            active &&
            maySteer &&
            (showAddRepo ? (
              <span className="inline-flex items-center gap-1">
                <Select
                  className="h-7 w-44 text-xs"
                  disabled={addingRepo}
                  defaultValue=""
                  onChange={(e) => e.target.value && handleAddRepo(e.target.value)}
                >
                  <option value="" disabled>
                    {addingRepo ? 'Adding…' : 'Select repo…'}
                  </option>
                  {addableRepos.map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.name}
                    </option>
                  ))}
                </Select>
                <Button size="sm" variant="ghost" onClick={() => setShowAddRepo(false)}>
                  Cancel
                </Button>
              </span>
            ) : (
              <Button size="sm" variant="ghost" onClick={() => setShowAddRepo(true)}>
                <Plus />
                Add repo
              </Button>
            ))}

          {/* Offered for ended sessions too: the per-turn change summaries are
              persisted events, so the diff outlives the sandbox even though live
              browsing does not. */}
          {hasRepo && (
            <Button
              size="sm"
              variant={showFiles ? 'secondary' : 'ghost'}
              data-testid="toggle-files"
              onClick={() => {
                const next = !showFiles;
                setShowFiles(next);
                localStorage.setItem('orchestra.showSessionFiles', String(next));
              }}
            >
              <FolderTree />
              Files
            </Button>
          )}
        </div>
      )}

      {connectError && (
        <Alert className="mb-2 shrink-0" title="Could not attach to this session">
          {connectError}
        </Alert>
      )}
      {actionError && (
        <Alert className="mb-2 shrink-0" onDismiss={() => setActionError(null)}>
          {actionError}
        </Alert>
      )}

      <div className="flex min-h-0 flex-1 gap-3">
        <div className="flex min-w-0 flex-1 flex-col" data-testid="session-transcript">
      <Thread
        messages={transcript.messages}
        showLogs={showLogs}
        isRunning={transcript.status === 'running'}
        onSend={handleSend}
        canSend={active && maySteer}
        composerPlaceholder={
          {
            viewer: 'Read-only — ask the owner for collaborator access',
            ended: 'Session ended',
            preparing: 'Preparing the sandbox…',
            starting: 'Waiting for the agent to connect…',
            working: 'Agent is working…',
            needs_human: 'Agent needs your input — reply to continue…',
            ready: 'Message the agent…',
          }[phase]
        }
        // The live mode: what the transcript last reported, falling back to what the
        // session was created with. The event wins because a mid-session switch never
        // writes the column — that is the create-time record, not the current state.
        mode={(plan.mode as AgentMode | null) ?? (meta?.agentMode as AgentMode | null) ?? 'agent'}
        // Omitted for a viewer or an ended session, so no control is shown whose only
        // possible outcome is a refusal.
        onModeChange={active && maySteer ? handleModeChange : undefined}
        composerNote={
          {
            viewer: 'Shared with you as a viewer — you can read this transcript but not steer it',
            ended: 'Session ended — transcript is read-only',
            // Says why the box is unavailable and that it is temporary, rather than leaving a
            // disabled control to be read as a bug.
            preparing: 'Preparing the sandbox — you can send a message once the agent is ready',
            starting: 'Sandbox is up; waiting for the agent to connect — you can send a message once it is ready',
            working: 'Agent is working — you can send a message when it finishes this turn',
            needs_human: 'Agent is waiting for your answer',
            ready: 'Send a message to the agent',
          }[phase]
        }
        empty={
          meta && !active
            ? 'Session ended — no transcript recorded'
            : 'Connecting to session…'
        }
      />
        </div>

        {/* No access gate: reading files needs the same authority as reading the
            transcript, and the API enforces exactly that. A viewer who can see
            the conversation can see the files it is about. */}
        {showFiles && (
          <aside className="flex w-[46%] min-w-0 flex-col overflow-hidden rounded-lg border border-border">
            <Suspense
              fallback={<div className="p-4 text-sm text-muted-foreground">Loading the file explorer…</div>}
            >
              <SessionFiles
                sessionId={sessionId}
                fs={fs}
                plan={plan}
                sandboxAlive={active}
                canBuild={active && maySteer}
                onBuild={handleBuildFromPlan}
              />
            </Suspense>
          </aside>
        )}
      </div>

      {owner && meta && (
        <SessionSharingDialog
          sessionId={sessionId}
          visibility={meta.visibility}
          open={showSharing}
          onOpenChange={setShowSharing}
          onVisibilityChange={(v: Visibility) => patchMeta({ visibility: v })}
        />
      )}

      <ConfirmDialog
        open={confirmEnd}
        onOpenChange={setConfirmEnd}
        title="End this session?"
        description="The worker pushes its final state and exits. The transcript stays readable."
        confirmLabel="End session"
        destructive
        busy={ending}
        onConfirm={handleEnd}
      />
    </div>
  );
}
