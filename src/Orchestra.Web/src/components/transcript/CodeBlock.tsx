import { Check, Copy } from 'lucide-react';
import { memo, useEffect, useRef, useState, type ReactNode } from 'react';
import { cn } from '../../lib/cn';
import { Button } from '../ui';
import { highlight, normalizeLang } from './highlight';

function useCopy(getText: () => string) {
  const [copied, setCopied] = useState(false);
  const copy = () => {
    navigator.clipboard.writeText(getText()).then(
      () => {
        setCopied(true);
        setTimeout(() => setCopied(false), 1500);
      },
      () => undefined,
    );
  };
  return { copied, copy };
}

export function CopyButton({ getText, label = 'Copy' }: { getText: () => string; label?: string }) {
  const { copied, copy } = useCopy(getText);
  return (
    <Button
      variant="ghost"
      size="icon-sm"
      onClick={copy}
      aria-label={copied ? 'Copied' : label}
      className="text-muted-foreground opacity-0 transition-opacity group-hover/code:opacity-100 focus-visible:opacity-100"
    >
      {copied ? <Check className="text-success" /> : <Copy />}
    </Button>
  );
}

/**
 * A fenced code block, syntax-highlighted by Shiki.
 *
 * Highlighting is asynchronous — the grammar and the WASM engine are fetched on
 * first use — so the block renders as plain text immediately and upgrades in
 * place. That ordering is deliberate: an agent streaming code should show the
 * code as it arrives, not a spinner that resolves after the turn is over.
 *
 * While a message is still streaming the text changes on every delta, so
 * highlighting is skipped until it settles. Re-tokenising a partial buffer on
 * each keystroke-sized chunk is both wasted work and visibly wrong, since an
 * unterminated string or brace mis-colours everything after it.
 */
export const CodeBlock = memo(function CodeBlock({
  code,
  language,
  streaming = false,
  className,
}: {
  code: string;
  language?: string;
  streaming?: boolean;
  className?: string;
}) {
  const [html, setHtml] = useState<string | null>(null);
  const codeRef = useRef(code);
  codeRef.current = code;

  useEffect(() => {
    if (streaming || !normalizeLang(language)) {
      setHtml(null);
      return;
    }
    let cancelled = false;
    highlight(code, language!).then((result) => {
      if (!cancelled) setHtml(result);
    });
    return () => {
      cancelled = true;
    };
  }, [code, language, streaming]);

  return (
    <div
      className={cn(
        'group/code relative my-2 overflow-hidden rounded-lg border border-border bg-background',
        className,
      )}
    >
      <div className="flex items-center justify-between border-b border-border/60 px-3 py-1">
        <span className="font-mono text-[0.65rem] uppercase tracking-wide text-muted-foreground">
          {language || 'code'}
        </span>
        <CopyButton getText={() => codeRef.current} label="Copy code" />
      </div>
      {html ? (
        // Shiki output is generated from the code we passed in, not from anything
        // the agent can inject as markup: it escapes text content and emits only
        // <pre>/<code>/<span> with inline colour styles.
        <div
          className="shiki-block overflow-x-auto p-3 text-xs leading-relaxed"
          dangerouslySetInnerHTML={{ __html: html }}
        />
      ) : (
        <pre className="overflow-x-auto p-3 text-xs leading-relaxed">
          <code className="font-mono">{code}</code>
        </pre>
      )}
    </div>
  );
});
