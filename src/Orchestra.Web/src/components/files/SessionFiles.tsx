import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { FileTree, useFileTree, useFileTreeSelection } from '@pierre/trees/react';
import { File as CodeFile, PatchDiff } from '@pierre/diffs/react';
import { FileQuestion, FolderOpen, Loader2, RefreshCw } from 'lucide-react';
import type { GitStatus } from '@pierre/trees';
import { Button, EmptyState } from '../ui';
import type { FsEntry, FsResult } from '../../services/api';
import type { SessionFs } from '../../hooks/useSessionFs';
import { cn } from '../../lib/cn';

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

/**
 * Map git's porcelain status codes onto the tree's vocabulary.
 *
 * Porcelain is two columns — index then working tree — so the code arrives as
 * "M ", " M", "MM", "??" and so on. Only the *kind* of change matters here, so
 * the first non-space character wins; anything unrecognised is left unmarked
 * rather than guessed at.
 */
function toGitStatus(code: string | undefined): GitStatus | null {
  if (!code) return null;
  if (code.includes('?')) return 'untracked';
  const letter = code.trim()[0];
  switch (letter) {
    case 'A':
      return 'added';
    case 'D':
      return 'deleted';
    case 'M':
    case 'U':
      return 'modified';
    case 'R':
      return 'renamed';
    case 'C':
      return 'added';
    case '!':
      return 'ignored';
    default:
      return null;
  }
}

function basename(path: string): string {
  const i = path.lastIndexOf('/');
  return i === -1 ? path : path.slice(i + 1);
}

export function SessionFiles({
  sessionId,
  fs,
  sandboxAlive,
}: {
  sessionId: string;
  fs: SessionFs;
  /** False once the sandbox is gone — live browsing is impossible, history is not. */
  sandboxAlive: boolean;
}) {
  const latestChanges = fs.changes.length > 0 ? fs.changes[fs.changes.length - 1] : null;
  const [tab, setTab] = useState<'changes' | 'files'>('changes');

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

  const paths = useMemo(
    // Directories need a trailing marker for the tree to treat them as branches
    // when they are empty; files are their path alone.
    () => entries.map((e) => (e.type === 'dir' ? `${e.path}/` : e.path)),
    [entries],
  );

  const gitStatus = useMemo(
    () =>
      entries
        .map((e) => ({ path: e.path, status: toGitStatus(e.status) }))
        .filter((e): e is { path: string; status: GitStatus } => e.status !== null),
    [entries],
  );

  const { model } = useFileTree({ paths, gitStatus, initialExpansion: 1 });
  const treeSelection = useFileTreeSelection(model);

  // Derived, not mirrored into state: the tree already owns the selection, and a
  // second copy synced by an effect can only ever be the same value one render
  // late. Directories are selectable too and are not readable as files.
  const selected = treeSelection.find((p) => !p.endsWith('/')) ?? null;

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
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex items-center gap-1 border-b border-border px-2 py-1.5">
        <TabButton active={tab === 'changes'} onClick={() => setTab('changes')}>
          Changes
          {latestChanges && latestChanges.files.length > 0 && (
            <span className="ml-1.5 rounded bg-muted px-1.5 py-0.5 text-[11px] tabular-nums text-muted-foreground">
              {latestChanges.files.length}
            </span>
          )}
        </TabButton>
        <TabButton active={tab === 'files'} onClick={() => setTab('files')}>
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

      {tab === 'changes' ? (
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
              <FileTree model={model} className="p-1" />
            )}
          </div>
          <div className="min-w-0 flex-1 overflow-auto">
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
  children,
}: {
  active: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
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

  return (
    <div className="min-h-0 flex-1 overflow-auto">
      <div className="border-b border-border px-3 py-2 text-sm text-muted-foreground">
        {changes.files.length} file{changes.files.length === 1 ? '' : 's'} changed
        {changes.truncated && ' — diff truncated; open Files to read the rest'}
      </div>
      <PatchDiff patch={changes.diff} />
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
  if (!result) return null;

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
      <CodeFile file={{ name: basename(path), contents: result.content ?? '' }} />
    </>
  );
}
