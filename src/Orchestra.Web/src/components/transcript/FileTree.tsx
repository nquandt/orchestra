import { useMemo } from 'react';
import { File, Folder } from 'lucide-react';

/**
 * A path listing rendered as a tree.
 *
 * `ls -R`, `find`, `git status --porcelain` and the agent's own directory tools
 * all emit flat path lists, and a flat list of eighty paths tells you far less
 * than the same eighty arranged by directory. This reconstructs the hierarchy
 * from the paths alone — no filesystem access, nothing fetched.
 */

interface Node {
  name: string;
  children: Map<string, Node>;
  isFile: boolean;
}

/**
 * True when the text is plausibly a list of paths worth drawing as a tree.
 *
 * Deliberately conservative: it wants several lines, most of which look like
 * paths with a separator, and none of which look like prose or command output
 * with columns. Getting this wrong turns readable output into a wrong-looking
 * tree, which is worse than leaving it alone.
 */
export function looksLikePathList(text: string): boolean {
  const lines = text.split('\n').map((l) => l.trim()).filter(Boolean);
  if (lines.length < 3 || lines.length > 500) return false;
  const pathish = lines.filter(
    (l) => /^[\w.@~-]/.test(l) && l.includes('/') && !/\s{2,}/.test(l) && !l.includes(' ') && l.length < 200,
  );
  return pathish.length >= 3 && pathish.length / lines.length > 0.8;
}

function build(paths: string[]): Node {
  const root: Node = { name: '', children: new Map(), isFile: false };
  for (const path of paths) {
    const segments = path.split('/').filter(Boolean);
    let node = root;
    segments.forEach((segment, i) => {
      const last = i === segments.length - 1;
      let child = node.children.get(segment);
      if (!child) {
        child = { name: segment, children: new Map(), isFile: last && !path.endsWith('/') };
        node.children.set(segment, child);
      }
      node = child;
    });
  }
  return root;
}

function Branch({ node, depth }: { node: Node; depth: number }) {
  // Directories first, then alphabetical — the ordering every file browser uses,
  // and the one that makes a tree scannable.
  const children = [...node.children.values()].sort((a, b) => {
    if (a.isFile !== b.isFile) return a.isFile ? 1 : -1;
    return a.name.localeCompare(b.name);
  });

  return (
    <>
      {children.map((child) => (
        <div key={child.name}>
          <div
            className="flex items-center gap-1.5 py-0.5 font-mono text-[0.7rem]"
            style={{ paddingLeft: `${depth * 0.9}rem` }}
          >
            {child.isFile ? (
              <File className="size-3 shrink-0 text-muted-foreground/60" />
            ) : (
              <Folder className="size-3 shrink-0 text-info/70" />
            )}
            <span className={child.isFile ? 'text-muted-foreground' : 'text-foreground'}>
              {child.name}
            </span>
          </div>
          {child.children.size > 0 && <Branch node={child} depth={depth + 1} />}
        </div>
      ))}
    </>
  );
}

export function FileTree({ paths }: { paths: string }) {
  const root = useMemo(
    () => build(paths.split('\n').map((l) => l.trim()).filter(Boolean)),
    [paths],
  );
  if (root.children.size === 0) return null;
  return (
    <div className="max-h-96 overflow-auto rounded-md border border-border p-1.5">
      <Branch node={root} depth={0} />
    </div>
  );
}
