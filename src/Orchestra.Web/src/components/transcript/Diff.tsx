import { useMemo } from 'react';
import { cn } from '../../lib/cn';

/**
 * A unified-diff renderer.
 *
 * Agents produce patches constantly — every `edit_file`, `apply_patch` or
 * `git diff` in a transcript — and rendering them as a monospace blob throws
 * away the one thing that makes a diff readable, which is that additions and
 * removals are different *kinds* of line rather than lines that happen to start
 * with different characters.
 *
 * Deliberately a parser for the unified format rather than a diffing library: we
 * are always *displaying* a diff somebody else computed, never computing one.
 */

type LineKind = 'add' | 'del' | 'ctx' | 'hunk' | 'meta';

interface DiffLine {
  kind: LineKind;
  text: string;
  /** Line number in the pre-image, absent for additions. */
  oldNo?: number;
  /** Line number in the post-image, absent for removals. */
  newNo?: number;
}

interface FilePatch {
  path: string;
  lines: DiffLine[];
  added: number;
  removed: number;
}

const HUNK = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/;

/** True if the text looks like a unified diff we can usefully render. */
export function looksLikeDiff(text: string): boolean {
  if (!text) return false;
  // A hunk header is the reliable marker. `diff --git` alone can appear in prose,
  // and leading +/- lines alone match ordinary bulleted output.
  return /^@@ -\d+(,\d+)? \+\d+(,\d+)? @@/m.test(text);
}

export function parseUnifiedDiff(text: string): FilePatch[] {
  const files: FilePatch[] = [];
  let current: FilePatch | undefined;
  let oldNo = 0;
  let newNo = 0;

  // Returns the node so `current` is assigned from an expression — assigning it
  // inside a closure defeats TypeScript's narrowing and leaves it `never`.
  const start = (path: string): FilePatch => {
    const file: FilePatch = { path, lines: [], added: 0, removed: 0 };
    files.push(file);
    return file;
  };

  for (const raw of text.split('\n')) {
    const gitHeader = /^diff --git a\/(.+?) b\/(.+)$/.exec(raw);
    if (gitHeader) {
      current = start(gitHeader[2]);
      continue;
    }

    // `+++ b/path` is the authoritative new-path line for plain unified diffs.
    const plusHeader = /^\+\+\+ (?:b\/)?(.+)$/.exec(raw);
    if (plusHeader) {
      const path = plusHeader[1].trim();
      if (!current) current = start(path);
      else if (current.path !== path && path !== '/dev/null') current.path = path;
      continue;
    }

    if (
      /^--- /.test(raw) ||
      /^(index|new file|deleted file|old mode|new mode|similarity|rename) /.test(raw)
    ) {
      continue;
    }

    const hunk = HUNK.exec(raw);
    if (hunk) {
      current ??= start('(patch)');
      oldNo = Number(hunk[1]);
      newNo = Number(hunk[2]);
      current.lines.push({ kind: 'hunk', text: raw });
      continue;
    }

    if (!current) continue;

    if (raw.startsWith('+')) {
      current.lines.push({ kind: 'add', text: raw.slice(1), newNo: newNo++ });
      current.added++;
    } else if (raw.startsWith('-')) {
      current.lines.push({ kind: 'del', text: raw.slice(1), oldNo: oldNo++ });
      current.removed++;
    } else if (raw.startsWith('\\')) {
      // "\ No newline at end of file"
      current.lines.push({ kind: 'meta', text: raw });
    } else {
      const body = raw.startsWith(' ') ? raw.slice(1) : raw;
      current.lines.push({ kind: 'ctx', text: body, oldNo: oldNo++, newNo: newNo++ });
    }
  }

  return files.filter((f) => f.lines.length > 0);
}

const KIND_CLASS: Record<LineKind, string> = {
  add: 'bg-success/10 text-foreground',
  del: 'bg-destructive/10 text-foreground',
  ctx: 'text-muted-foreground',
  hunk: 'bg-muted/60 text-muted-foreground',
  meta: 'text-muted-foreground/60 italic',
};

const SIGIL: Record<LineKind, string> = { add: '+', del: '-', ctx: ' ', hunk: '', meta: '' };

export function DiffView({ patch, className }: { patch: string; className?: string }) {
  const files = useMemo(() => parseUnifiedDiff(patch), [patch]);
  if (files.length === 0) return null;

  return (
    <div className={cn('flex flex-col gap-2', className)}>
      {files.map((file, i) => (
        <div key={`${file.path}:${i}`} className="overflow-hidden rounded-md border border-border">
          <div className="flex items-center gap-2 border-b border-border/60 bg-card/60 px-2 py-1">
            <span className="min-w-0 flex-1 truncate font-mono text-[0.7rem]">{file.path}</span>
            {file.added > 0 && (
              <span className="font-mono text-[0.65rem] text-success">+{file.added}</span>
            )}
            {file.removed > 0 && (
              <span className="font-mono text-[0.65rem] text-destructive">−{file.removed}</span>
            )}
          </div>
          <div className="max-h-96 overflow-auto">
            <table className="w-full border-collapse font-mono text-[0.7rem] leading-relaxed">
              <tbody>
                {file.lines.map((line, j) => (
                  <tr key={j} className={KIND_CLASS[line.kind]}>
                    {/* Line numbers are select-none so copying a diff yields the
                        code, not the gutter. */}
                    <td className="w-10 select-none px-1.5 text-right align-top text-muted-foreground/50">
                      {line.oldNo ?? ''}
                    </td>
                    <td className="w-10 select-none px-1.5 text-right align-top text-muted-foreground/50">
                      {line.newNo ?? ''}
                    </td>
                    <td className="w-3 select-none pl-1 align-top">{SIGIL[line.kind]}</td>
                    <td className="whitespace-pre-wrap break-all pr-2 align-top">{line.text}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      ))}
    </div>
  );
}
