import { ChevronRight, Info, ScrollText, Wrench } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { cn } from '../../lib/cn';
import { Markdown } from './Markdown';

export function TextPart({ text, streaming }: { text: string; streaming?: boolean }) {
  return (
    <>
      <Markdown content={text} />
      {streaming && (
        <span className="animate-caret ml-0.5 inline-block h-[1em] w-0.5 translate-y-0.5 bg-primary" />
      )}
    </>
  );
}

/** The props every collapsible part takes, mirroring a tool-call message part. */
interface PartProps {
  toolName?: string;
  argsText?: string;
  result?: string;
  isError?: boolean;
}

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

/** A real agent tool call. */
export const ToolPart = ({ toolName, argsText, result, isError }: PartProps) => (
  <Collapsible
    icon={<Wrench />}
    label={toolName}
    tone={isError ? 'error' : 'muted'}
    detail={argsText ? argsText.slice(0, 120) : undefined}
    defaultOpen={isError === true}
  >
    {argsText && (
      <div className="mb-1.5">
        <div className="mb-0.5 text-[0.65rem] uppercase tracking-wide text-muted-foreground/70">
          Arguments
        </div>
        <Pre text={argsText} />
      </div>
    )}
    <div className="mb-0.5 text-[0.65rem] uppercase tracking-wide text-muted-foreground/70">
      {isError ? 'Error' : 'Result'}
    </div>
    <Pre text={typeof result === 'string' ? result : JSON.stringify(result, null, 2)} error={isError} />
  </Collapsible>
);

/**
 * A coalesced run of worker stdout, in the position it occurred (WQ-03).
 *
 * The count in the header is the point: it turns "screens of stdout" into one
 * line that says how much there is, without moving it away from the tool call it
 * explains.
 */
export const WorkerLogPart = ({ result, isError }: PartProps) => {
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
export const SystemNotePart = ({ result, isError }: PartProps) => {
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

