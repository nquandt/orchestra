import type { TextMessagePartComponent, ToolCallMessagePartComponent } from '@assistant-ui/react';
import { ChevronRight, FileDiff, FolderTree, Info, ScrollText, Wrench } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { cn } from '../../lib/cn';
import { Badge } from '../ui';
import { CodeBlock } from './CodeBlock';
import { DiffView, looksLikeDiff, parseUnifiedDiff } from './Diff';
import { FileTree, looksLikePathList } from './FileTree';
import { Markdown } from './Markdown';
import { SYSTEM_NOTE_TOOL, WORKER_LOG_TOOL } from './adapter';

export const TextPart: TextMessagePartComponent = ({ text, status }) => {
  const streaming = status?.type === 'running';
  return (
    <>
      <Markdown content={text} streaming={streaming} />
      {streaming && (
        <span className="animate-caret ml-0.5 inline-block h-[1em] w-0.5 translate-y-0.5 bg-primary" />
      )}
    </>
  );
};

/**
 * The shared shell for everything that is "the agent did a thing" rather than
 * "the agent said a thing": tool calls, worker log runs, system notes.
 *
 * Collapsed by default, which is the visual half of WQ-03 — these are the rows
 * you scan past until the moment you need them, and the old feed gave them the
 * same weight as the agent's own words.
 */
function Collapsible({
  icon,
  label,
  detail,
  tone = 'muted',
  defaultOpen = false,
  children,
}: {
  icon: ReactNode;
  label: ReactNode;
  detail?: ReactNode;
  tone?: 'muted' | 'error';
  defaultOpen?: boolean;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <div
      className={cn(
        'my-1 overflow-hidden rounded-lg border text-xs',
        tone === 'error' ? 'border-destructive/40 bg-destructive/5' : 'border-border bg-card/50',
      )}
    >
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="flex w-full items-center gap-1.5 px-2 py-1.5 text-left transition-colors hover:bg-accent/40"
      >
        <ChevronRight
          className={cn(
            'size-3.5 shrink-0 text-muted-foreground transition-transform',
            open && 'rotate-90',
          )}
        />
        <span
          className={cn(
            'shrink-0 [&_svg]:size-3.5',
            tone === 'error' ? 'text-destructive' : 'text-muted-foreground',
          )}
        >
          {icon}
        </span>
        <span className={cn('font-mono', tone === 'error' && 'text-destructive')}>{label}</span>
        {detail && <span className="truncate text-muted-foreground/80">{detail}</span>}
      </button>
      {open && <div className="border-t border-border/60 px-2 py-1.5">{children}</div>}
    </div>
  );
}

function Pre({ text, error }: { text: string; error?: boolean }) {
  return (
    <pre
      className={cn(
        'max-h-80 overflow-auto whitespace-pre-wrap break-words font-mono text-[0.7rem] leading-relaxed',
        error ? 'text-destructive' : 'text-muted-foreground',
      )}
    >
      {text}
    </pre>
  );
}

/** Extension → Shiki language hint, for tools that name the file they touched. */
const EXT_LANG: Record<string, string> = {
  ts: 'ts', tsx: 'tsx', js: 'js', jsx: 'jsx', mjs: 'js', cjs: 'js',
  json: 'json', md: 'md', markdown: 'md', yml: 'yaml', yaml: 'yaml',
  css: 'css', html: 'html', xml: 'xml', sql: 'sql', sh: 'bash', bash: 'bash',
  py: 'python', cs: 'csharp', go: 'go', rs: 'rust',
};

/** Pull a file path out of a tool's JSON arguments, if it names one. */
function pathFromArgs(argsText: string | undefined): string | null {
  if (!argsText) return null;
  try {
    const args = JSON.parse(argsText) as Record<string, unknown>;
    for (const key of ['path', 'file', 'filePath', 'file_path', 'filename']) {
      const value = args[key];
      if (typeof value === 'string' && value) return value;
    }
  } catch {
    /* args are not always JSON */
  }
  return null;
}

function langForPath(path: string | null): string | undefined {
  if (!path) return undefined;
  const ext = path.split('.').pop()?.toLowerCase();
  return ext ? EXT_LANG[ext] : undefined;
}

/**
 * How a tool result should be drawn.
 *
 * Chosen from the *shape of the output*, not from the tool's name. Agents differ
 * on what they call things — `edit_file`, `apply_patch`, `str_replace` — but a
 * unified diff always has hunk headers and a path listing always looks like
 * paths. Sniffing the content means a new tool gets good rendering for free, and
 * a tool whose output is not what its name suggests still renders honestly.
 *
 * Everything falls back to monospace text, which is never wrong, only plain.
 */
function ResultBody({
  result,
  isError,
  argsText,
}: {
  result: unknown;
  isError?: boolean;
  argsText?: string;
}) {
  const text = typeof result === 'string' ? result : JSON.stringify(result, null, 2);

  // An error is an error — never dress it up as a diff or a tree.
  if (isError) return <Pre text={text} error />;

  if (looksLikeDiff(text)) {
    const files = parseUnifiedDiff(text);
    if (files.length > 0) return <DiffView patch={text} />;
  }

  if (looksLikePathList(text)) return <FileTree paths={text} />;

  const path = pathFromArgs(argsText);
  const lang = langForPath(path);
  // Only highlight when we know the language AND the body is substantial enough
  // to be a file rather than a one-line status message.
  if (lang && text.includes('\n')) {
    return <CodeBlock code={text} language={lang} className="my-0" />;
  }

  return <Pre text={text} />;
}

/**
 * A real agent tool call.
 *
 * The header shows the tool name and the file it touched where there is one,
 * because "edit_file" tells you nothing and "edit_file src/router.tsx" tells you
 * most of what you wanted.
 */
export const ToolPart: ToolCallMessagePartComponent = ({ toolName, argsText, result, isError }) => {
  const path = pathFromArgs(argsText);
  const text = typeof result === 'string' ? result : '';
  const isDiff = !isError && looksLikeDiff(text);
  const isTree = !isError && !isDiff && looksLikePathList(text);

  return (
    <Collapsible
      icon={isDiff ? <FileDiff /> : isTree ? <FolderTree /> : <Wrench />}
      label={toolName}
      tone={isError ? 'error' : 'muted'}
      detail={path ?? (argsText ? argsText.slice(0, 120) : undefined)}
      // A diff is the thing you actually want to read, so it opens by default.
      // Everything else stays collapsed until asked for.
      defaultOpen={isError === true || isDiff}
    >
      {argsText && !path && (
        <div className="mb-1.5">
          <div className="mb-0.5 text-[0.65rem] uppercase tracking-wide text-muted-foreground/70">
            Arguments
          </div>
          <Pre text={argsText} />
        </div>
      )}
      <div className="mb-0.5 text-[0.65rem] uppercase tracking-wide text-muted-foreground/70">
        {isError ? 'Error' : isDiff ? 'Changes' : 'Result'}
      </div>
      <ResultBody result={result} isError={isError} argsText={argsText} />
    </Collapsible>
  );
};

/**
 * A coalesced run of worker stdout, in the position it occurred (WQ-03).
 *
 * The count in the header is the point: it turns "screens of stdout" into one
 * line that says how much there is, without moving it away from the tool call it
 * explains.
 */
export const WorkerLogPart: ToolCallMessagePartComponent = ({ result, isError }) => {
  const text = typeof result === 'string' ? result : String(result ?? '');
  const lines = text ? text.split('\n').length : 0;
  return (
    <Collapsible
      icon={<ScrollText />}
      label="worker"
      tone={isError ? 'error' : 'muted'}
      detail={`${lines} line${lines === 1 ? '' : 's'}`}
      defaultOpen={isError === true}
    >
      <Pre text={text} error={isError} />
    </Collapsible>
  );
};

/** A system note — "attached to session", "context compacted", and friends. */
export const SystemNotePart: ToolCallMessagePartComponent = ({ result, isError }) => {
  const text = typeof result === 'string' ? result : String(result ?? '');
  return isError ? (
    <Collapsible icon={<Info />} label="system" tone="error" defaultOpen>
      <Pre text={text} error />
    </Collapsible>
  ) : (
    <div className="my-1 flex items-start gap-1.5 text-xs italic text-muted-foreground">
      <Info className="mt-0.5 size-3.5 shrink-0" />
      <span className="min-w-0 break-words">{text}</span>
    </div>
  );
};

export const TOOL_COMPONENTS = {
  by_name: {
    [WORKER_LOG_TOOL]: WorkerLogPart,
    [SYSTEM_NOTE_TOOL]: SystemNotePart,
  },
  Fallback: ToolPart,
};

export function OriginBadge({ origin }: { origin?: unknown }) {
  if (typeof origin !== 'string' || !origin) return null;
  // Which client sent this follow-up. This is what makes a session driven from
  // both the portal and a TUI legible rather than confusing.
  return <Badge variant="outline">from {origin}</Badge>;
}
