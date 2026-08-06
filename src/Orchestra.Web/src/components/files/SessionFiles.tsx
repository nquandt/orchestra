import { Component, useEffect, useMemo, useState, type ErrorInfo, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { PatchDiff } from '@pierre/diffs/react';
import { FileQuestion, FolderOpen, Loader2, RefreshCw } from 'lucide-react';
import { Button, EmptyState } from '../ui';
import type { FsEntry, FsResult } from '../../services/api';
import type { SessionFs } from '../../hooks/useSessionFs';
import type { SessionPlan } from '../../hooks/useSessionPlan';
import { PlanPane } from './PlanPane';
import { cn } from '../../lib/cn';
import { splitPatchByFile } from './patch';
import { FileTreeView } from './FileTreeView';
import { CodeBlock } from '../transcript/CodeBlock';

/**
 * The session's working tree, as it exists on the sandbox right now.
 *
 * Two panes, because the two questions are different: the tree answers "what is
 * in this repo" and the Changes tab answers "what has the agent done". The
 * second is the one people actually came for — reviewing a diff before it is
 * pushed — so it is the default tab whenever there is anything to show.
 *
 * **The two halves have different lifetimes, and that is deliberate.** Browsing
 * is a live conversation with the sandbox and stops working the moment the
 * sandbox is gone. The per-turn change summaries are persisted events, so they
 * outlive the sandbox and remain readable for an ended session. Rather than hide
 * the difference, the UI states it: an ended session shows its changes and says
 * plainly why the tree is unavailable.
 */

/** Recursion depth for the initial listing. */
const TREE_DEPTH = 6;

/** File extension, which is what the highlighter keys its grammar on. */
function extensionOf(path: string): string | undefined {
  const name = path.slice(path.lastIndexOf('/') + 1);
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : undefined;
}

/**
 * Keeps a throwing renderer inside the panel.
 *
 * `@pierre/diffs` throws on input it dislikes, and this panel feeds it whatever
 * an agent produced — binary-ish patches, truncated hunks, encodings nobody
 * planned for. Without a boundary any one of those takes the whole session page
 * down, losing the transcript and the composer along with the diff. The blast
 * radius of a bad diff must be the diff.
 */
class RenderBoundary extends Component<
  { children: ReactNode; label: string },
  { error: Error | null }
> {
  state: { error: Error | null } = { error: null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error(`SessionFiles: ${this.props.label} renderer failed`, error, info.componentStack);
  }

  render() {
    if (this.state.error) {
      return (
        <div className="p-4 text-sm">
          <p className="font-medium text-destructive">This {this.props.label} could not be displayed.</p>
          <p className="mt-1 text-muted-foreground">{this.state.error.message}</p>
        </div>
      );
    }
    return this.props.children;
  }
}

export function SessionFiles({
  sessionId,
  fs,
  plan,
  sandboxAlive,
  canBuild,
  onBuild,
}: {
  sessionId: string;
  fs: SessionFs;
  plan: SessionPlan;
  /** False once the sandbox is gone — live browsing is impossible, history is not. */
  sandboxAlive: boolean;
  /** False for a viewer, an ended session, or while a turn is in flight. */
  canBuild: boolean;
  onBuild: (opts: { fresh: boolean }) => void;
}) {
  const latestChanges = fs.changes.length > 0 ? fs.changes[fs.changes.length - 1] : null;
  const [tab, setTab] = useState<'plan' | 'changes' | 'files'>('changes');

  // Clear the unseen dot as soon as the user is actually looking at the plan — including
  // when they were already on the tab and a new plan arrived under them.
  useEffect(() => {
    if (tab === 'plan' && plan.unseen) plan.markSeen();
  }, [tab, plan]);

  // A query rather than a fetch-in-effect, so the loading and error states come
  // for free and nothing calls setState on mount. The turn counter is part of the
  // key: when the agent finishes a turn that touched files, the tree on screen is
  // stale by definition and refetching is the correct response.
  const treeQuery = useQuery({
    queryKey: ['session-fs', sessionId, 'tree', fs.changes.length],
    queryFn: async () => {
      const result = await fs.request('fs_list', { path: '', depth: TREE_DEPTH });
      if (!result.ok) throw new Error(result.error);
      return result as Extract<FsResult, { op: 'fs_list'; ok: true }>;
    },
    enabled: sandboxAlive,
    // Retrying a dead sandbox just delays the honest answer by three timeouts.
    retry: false,
    staleTime: Infinity,
    placeholderData: (prev) => prev,
  });

  // Memoized rather than defaulted inline: a fresh `[]` on every render would be
  // a new dependency each time, so the tree below would rebuild continuously
  // while the listing is still loading.
  const entries = useMemo<FsEntry[]>(() => treeQuery.data?.entries ?? [], [treeQuery.data]);
  const treeError = treeQuery.error instanceof Error ? treeQuery.error.message : null;

  // Selection lives here now that the tree is a controlled component.
  const [selected, setSelected] = useState<string | null>(null);

  // Keying the query on the path means a fast click through the tree resolves to
  // the last *selection* rather than whichever read happened to return last.
  const fileQuery = useQuery({
    queryKey: ['session-fs', sessionId, 'file', selected],
    queryFn: async () => {
      const result = await fs.request('fs_read', { path: selected! });
      if (!result.ok) throw new Error(result.error);
      return result as Extract<FsResult, { op: 'fs_read'; ok: true }>;
    },
    enabled: !!selected && sandboxAlive,
    retry: false,
  });

  return (
    <div className="flex h-full min-h-0 flex-col" data-testid="session-files">
      <div className="flex items-center gap-1 border-b border-border px-2 py-1.5">
        <TabButton active={tab === 'plan'} onClick={() => setTab('plan')} testId="tab-plan">
          Plan
          {/* Without the dot the feature is invisible to exactly the user it is for: a
              plan that updates while they are reading the diff leaves no trace. */}
          {plan.unseen && (
            <span
              className="ml-1.5 inline-block size-1.5 rounded-full bg-primary"
              aria-label="Plan updated"
              data-testid="plan-unseen"
            />
          )}
        </TabButton>
        <TabButton active={tab === 'changes'} onClick={() => setTab('changes')} testId="tab-changes">
          Changes
          {latestChanges && latestChanges.files.length > 0 && (
            <span className="ml-1.5 rounded bg-muted px-1.5 py-0.5 text-[11px] tabular-nums text-muted-foreground">
              {latestChanges.files.length}
            </span>
          )}
        </TabButton>
        <TabButton active={tab === 'files'} onClick={() => setTab('files')} testId="tab-files">
          Files
        </TabButton>
        <div className="ml-auto flex items-center gap-1">
          {fs.busy && <Loader2 className="size-3.5 animate-spin text-muted-foreground" />}
          {sandboxAlive && tab === 'files' && (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => void treeQuery.refetch()}
              disabled={treeQuery.isFetching}
            >
              <RefreshCw className={cn('size-3.5', treeQuery.isFetching && 'animate-spin')} />
              Refresh
            </Button>
          )}
        </div>
      </div>

      {tab === 'plan' ? (
        // Deliberately not gated on `sandboxAlive`: the plan is transcript-derived and
        // outlives the sandbox, which is the same argument that made per-turn changes
        // readable after a session ends.
        <PlanPane entries={plan.entries} mode={plan.mode} canBuild={canBuild} onBuild={onBuild} />
      ) : tab === 'changes' ? (
        <ChangesPane changes={latestChanges} />
      ) : !sandboxAlive ? (
        <EmptyState
          icon={<FolderOpen />}
          title="This session's sandbox is gone"
          description="Browsing the working tree needs a running sandbox. The per-turn changes above are kept with the session and stay readable."
        />
      ) : (
        <div className="flex min-h-0 flex-1">
          <div className="w-64 shrink-0 overflow-auto border-r border-border">
            {treeError ? (
              <p className="p-3 text-sm text-destructive">{treeError}</p>
            ) : treeQuery.isPending ? (
              <p className="p-3 text-sm text-muted-foreground">Reading the workspace…</p>
            ) : (
              <FileTreeView entries={entries} selected={selected} onSelect={setSelected} />
            )}
          </div>
          <div className="min-w-0 flex-1 overflow-auto" data-testid="file-pane">
            <FilePane
              path={selected}
              result={fileQuery.data ?? null}
              error={fileQuery.error instanceof Error ? fileQuery.error.message : null}
              loading={fileQuery.isFetching}
            />
          </div>
        </div>
      )}
    </div>
  );
}

function TabButton({
  active,
  onClick,
  testId,
  children,
}: {
  active: boolean;
  onClick: () => void;
  testId: string;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      data-testid={testId}
      onClick={onClick}
      className={cn(
        'flex items-center rounded px-2.5 py-1 text-sm transition-colors',
        active ? 'bg-muted font-medium text-foreground' : 'text-muted-foreground hover:text-foreground',
      )}
    >
      {children}
    </button>
  );
}

function ChangesPane({ changes }: { changes: SessionFs['changes'][number] | null }) {
  if (!changes || changes.files.length === 0) {
    return (
      <EmptyState
        icon={<FileQuestion />}
        title="No changes yet"
        description="Once the agent finishes a turn that touches files, its diff appears here — before anything is pushed."
      />
    );
  }

  // One PatchDiff per file: the renderer accepts exactly one file diff at a time.
  const patches = splitPatchByFile(changes.diff);

  return (
    <div className="min-h-0 flex-1 overflow-auto" data-testid="changes-pane">
      <div className="border-b border-border px-3 py-2 text-sm text-muted-foreground">
        {changes.files.length} file{changes.files.length === 1 ? '' : 's'} changed
        {changes.truncated && ' — diff truncated; open Files to read the rest'}
      </div>
      {patches.length === 0 ? (
        // Files changed but the patch did not survive: a truncated diff can cut
        // before the first `diff --git`. Say so rather than render nothing.
        <p className="p-4 text-sm text-muted-foreground">
          {changes.truncated
            ? 'The diff for this turn was too large to include in full.'
            : 'No renderable diff for this turn.'}
        </p>
      ) : (
        patches.map((patch, i) => (
          // Keyed by index: a patch's position in the turn is stable, and its text
          // can legitimately repeat across turns.
          <RenderBoundary key={i} label="diff">
            <div data-testid="patch-diff">
              <PatchDiff patch={patch} />
            </div>
          </RenderBoundary>
        ))
      )}
    </div>
  );
}

function FilePane({
  path,
  result,
  error,
  loading,
}: {
  path: string | null;
  result: Extract<FsResult, { op: 'fs_read'; ok: true }> | null;
  error: string | null;
  loading: boolean;
}) {
  if (!path) {
    return (
      <EmptyState
        icon={<FolderOpen />}
        title="Select a file"
        description="Pick a file from the tree to read it as the agent sees it right now."
      />
    );
  }
  if (loading) return <p className="p-4 text-sm text-muted-foreground">Reading {path}…</p>;
  if (error) return <p className="p-4 text-sm text-destructive">{error}</p>;
  // Not loading, no error, no data: the query is idle. Rendering null here left a
  // blank pane next to a highlighted selection, which reads as a broken feature
  // rather than a pending one — say what is happening instead.
  if (!result) return <p className="p-4 text-sm text-muted-foreground">Waiting for {path}…</p>;

  if (result.binary) {
    return <p className="p-4 text-sm text-muted-foreground">{path} is a binary file.</p>;
  }

  return (
    <>
      {result.truncated && (
        <p className="border-b border-border px-3 py-2 text-xs text-muted-foreground">
          Showing the first 128 KB of {result.size.toLocaleString()} bytes.
        </p>
      )}
      <RenderBoundary label="file">
        {/* The app's own Shiki-backed block, not @pierre/diffs' File. That
            component mounts its custom element and then renders nothing here,
            while its sibling PatchDiff works perfectly — and this one is already
            proven in the transcript, so the file viewer and the agent's code
            output look identical rather than merely similar. */}
        <CodeBlock code={result.content ?? ''} language={extensionOf(path)} />
      </RenderBoundary>
    </>
  );
}
