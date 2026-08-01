import { Check, Copy } from 'lucide-react';
import { memo, useState, type ReactNode } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { Button } from '../ui';

function CodeBlock({ children, language }: { children: ReactNode; language?: string }) {
  const [copied, setCopied] = useState(false);

  const copy = () => {
    navigator.clipboard.writeText(String(children)).then(
      () => {
        setCopied(true);
        setTimeout(() => setCopied(false), 1500);
      },
      () => undefined,
    );
  };

  return (
    <div className="group/code relative my-2 overflow-hidden rounded-lg border border-border bg-background">
      <div className="flex items-center justify-between border-b border-border/60 px-3 py-1">
        <span className="font-mono text-[0.65rem] uppercase tracking-wide text-muted-foreground">
          {language || 'code'}
        </span>
        <Button
          variant="ghost"
          size="icon-sm"
          onClick={copy}
          aria-label={copied ? 'Copied' : 'Copy code'}
          className="text-muted-foreground opacity-0 transition-opacity group-hover/code:opacity-100 focus-visible:opacity-100"
        >
          {copied ? <Check className="text-success" /> : <Copy />}
        </Button>
      </div>
      <pre className="overflow-x-auto p-3 text-xs leading-relaxed">
        <code className="font-mono">{children}</code>
      </pre>
    </div>
  );
}

/**
 * Assistant markdown.
 *
 * GFM is on, so tables and task lists render. Code blocks get a language label
 * and copy-to-clipboard.
 *
 * **Syntax highlighting is deliberately not here yet**, and that is a trade
 * rather than an oversight: every highlighter worth using (shiki, highlight.js,
 * prism) is tens of kilobytes of grammars, and the deferred file-explorer /
 * diff-review work will need a highlighter of its own. Picking one now for chat
 * alone risks having to pick a second one later and shipping both. It belongs
 * with that work, and the code-block seam here is where it plugs in.
 *
 * Memoised on content because a streaming assistant message re-renders on every
 * delta, and re-parsing the whole markdown tree each time is the one thing that
 * makes a long streaming turn feel slow.
 */
export const Markdown = memo(function Markdown({ content }: { content: string }) {
  return (
    <div className="chat-markdown text-sm leading-relaxed break-words">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={{
          code: ({ children, className }) => {
            const language = /language-(\w+)/.exec(className ?? '')?.[1];
            const isBlock = !!language || String(children).includes('\n');
            return isBlock ? (
              <CodeBlock language={language}>{children}</CodeBlock>
            ) : (
              <code className="rounded bg-muted px-1 py-0.5 font-mono text-[0.85em]">
                {children}
              </code>
            );
          },
          // `pre` is unwrapped: CodeBlock renders its own, so the default would
          // nest one inside another.
          pre: ({ children }) => <>{children}</>,
          a: ({ href, children }) => (
            <a
              href={href}
              target="_blank"
              rel="noreferrer"
              className="text-primary underline underline-offset-2"
            >
              {children}
            </a>
          ),
          table: ({ children }) => (
            <div className="my-2 overflow-x-auto">
              <table className="md-table w-full border-collapse text-xs">{children}</table>
            </div>
          ),
          ul: ({ children }) => <ul className="my-1.5 list-disc pl-5">{children}</ul>,
          ol: ({ children }) => <ol className="my-1.5 list-decimal pl-5">{children}</ol>,
          p: ({ children }) => <p className="my-1.5 first:mt-0 last:mb-0">{children}</p>,
          blockquote: ({ children }) => (
            <blockquote className="my-2 border-l-2 border-border pl-3 text-muted-foreground">
              {children}
            </blockquote>
          ),
          h1: ({ children }) => <h1 className="mb-1 mt-3 text-base font-semibold">{children}</h1>,
          h2: ({ children }) => <h2 className="mb-1 mt-3 text-sm font-semibold">{children}</h2>,
          h3: ({ children }) => <h3 className="mb-1 mt-2 text-sm font-semibold">{children}</h3>,
        }}
      >
        {content}
      </ReactMarkdown>
    </div>
  );
});
