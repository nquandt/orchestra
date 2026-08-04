import { useMemo, useState } from 'react';
import { ChevronDown, ChevronRight, File, Folder, FolderOpen } from 'lucide-react';
import type { FsEntry } from '../../services/api';
import { cn } from '../../lib/cn';

/**
 * The workspace tree.
 *
 * Written here rather than taken from a library, after `@pierre/trees` (still
 * `1.0.0-beta.6`) rendered zero rows in every configuration tried and, given a
 * fresh options object, rebuilt its model on each render tightly enough to stop
 * the tab responding. It also pulls a preact 11 beta into a React 19 app. Its
 * sibling `@pierre/diffs` is stable and stayed — it does the harder job of
 * syntax-highlighting diffs and files, and it does it well.
 *
 * The requirements here are genuinely modest: build a hierarchy from flat paths,
 * expand and collapse, colour by git status, report the selected file. That is
 * worth eighty lines of code we control rather than a beta dependency on the
 * critical path of a feature people are waiting on.
 */

interface Node {
  name: string;
  path: string;
  isDir: boolean;
  status?: string;
  size?: number;
  children: Node[];
}

/** Colour by what git says happened, so a changed file is findable without reading every name. */
function statusClass(status: string | undefined): string {
  if (!status) return 'text-foreground';
  if (status.includes('?')) return 'text-emerald-400';
  switch (status.trim()[0]) {
    case 'A':
    case 'C':
      return 'text-emerald-400';
    case 'M':
    case 'U':
      return 'text-amber-400';
    case 'D':
      return 'text-red-400';
    case 'R':
      return 'text-sky-400';
    default:
      return 'text-foreground';
  }
}

/**
 * Assemble a tree from the flat listing.
 *
 * Directories are taken both from explicit `dir` entries and from the segments of
 * file paths, because a listing capped at its entry limit can name a file whose
 * parent never made it into the response. Missing that case leaves files with no
 * branch to hang from, and they silently vanish from the tree.
 */
function buildTree(entries: FsEntry[]): Node[] {
  const dirs = new Map<string, Node>();
  const root: Node[] = [];

  const ensureDir = (path: string): Node => {
    const existing = dirs.get(path);
    if (existing) return existing;

    const idx = path.lastIndexOf('/');
    const name = idx === -1 ? path : path.slice(idx + 1);
    const node: Node = { name, path, isDir: true, children: [] };
    dirs.set(path, node);

    if (idx === -1) root.push(node);
    else ensureDir(path.slice(0, idx)).children.push(node);
    return node;
  };

  for (const entry of entries) {
    if (entry.type === 'dir') {
      const node = ensureDir(entry.path);
      node.status ??= entry.status;
      continue;
    }
    const idx = entry.path.lastIndexOf('/');
    const node: Node = {
      name: entry.name,
      path: entry.path,
      isDir: false,
      status: entry.status,
      size: entry.size,
      children: [],
    };
    if (idx === -1) root.push(node);
    else ensureDir(entry.path.slice(0, idx)).children.push(node);
  }

  // Directories first, then alphabetical — the ordering every file browser uses,
  // and the one that makes a deep tree scannable.
  const sort = (nodes: Node[]): Node[] => {
    nodes.sort((a, b) =>
      a.isDir === b.isDir ? a.name.localeCompare(b.name) : a.isDir ? -1 : 1,
    );
    for (const n of nodes) if (n.children.length) sort(n.children);
    return nodes;
  };
  return sort(root);
}

export function FileTreeView({
  entries,
  selected,
  onSelect,
}: {
  entries: FsEntry[];
  selected: string | null;
  onSelect: (path: string) => void;
}) {
  const tree = useMemo(() => buildTree(entries), [entries]);

  // Directories holding a changed file start open: the reason to open this panel
  // is almost always to look at what changed, and making someone click down to it
  // defeats the point.
  const initiallyOpen = useMemo(() => {
    const open = new Set<string>();
    for (const e of entries) {
      if (!e.status || e.type === 'dir') continue;
      const parts = e.path.split('/');
      for (let i = 1; i < parts.length; i++) open.add(parts.slice(0, i).join('/'));
    }
    return open;
  }, [entries]);

  const [toggled, setToggled] = useState<Set<string>>(new Set());

  // Expansion is the initial state XOR what the user has since toggled, so a
  // refetch cannot collapse a directory they deliberately opened.
  const isOpen = (path: string) => initiallyOpen.has(path) !== toggled.has(path);

  const toggle = (path: string) =>
    setToggled((prev) => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });

  if (tree.length === 0) {
    return <p className="p-3 text-sm text-muted-foreground">This workspace is empty.</p>;
  }

  const renderNodes = (nodes: Node[], depth: number): React.ReactNode =>
    nodes.map((node) => {
      const open = node.isDir && isOpen(node.path);
      return (
        <div key={node.path}>
          <button
            type="button"
            onClick={() => (node.isDir ? toggle(node.path) : onSelect(node.path))}
            title={node.path}
            // Addressable by path so the Playwright suite can open a known fixture file
            // without depending on tree ordering or indentation.
            data-testid={`file-tree-node-${node.path}`}
            className={cn(
              'flex w-full items-center gap-1 rounded px-1 py-0.5 text-left text-[13px] hover:bg-muted',
              selected === node.path && 'bg-muted font-medium',
            )}
            style={{ paddingLeft: `${depth * 12 + 4}px` }}
          >
            {node.isDir ? (
              <>
                {open ? (
                  <ChevronDown className="size-3 shrink-0 text-muted-foreground" />
                ) : (
                  <ChevronRight className="size-3 shrink-0 text-muted-foreground" />
                )}
                {open ? (
                  <FolderOpen className="size-3.5 shrink-0 text-muted-foreground" />
                ) : (
                  <Folder className="size-3.5 shrink-0 text-muted-foreground" />
                )}
              </>
            ) : (
              <>
                <span className="size-3 shrink-0" />
                <File className="size-3.5 shrink-0 text-muted-foreground" />
              </>
            )}
            <span className={cn('truncate', statusClass(node.status))}>{node.name}</span>
          </button>
          {open && node.children.length > 0 && renderNodes(node.children, depth + 1)}
        </div>
      );
    });

  return <div className="py-1" data-testid="file-tree">{renderNodes(tree, 0)}</div>;
}
