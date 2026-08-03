import { memo } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { CodeBlock } from './CodeBlock';

/**
 * Assistant markdown.
 *
 * GFM is on, so tables and task lists render. Code blocks are syntax-highlighted
 * by Shiki with a language label and copy-to-clipboard — see `CodeBlock`, which
 * fetches grammars on demand so none of that sits in the initial bundle.
 *
 * Memoised on content because a streaming assistant message re-renders on every
 * delta, and re-parsing the whole markdown tree each time is the one thing that
 * makes a long streaming turn feel slow.
 */
export const Markdown = memo(function Markdown({
  content,
  streaming = false,
}: {
  content: string;
  streaming?: boolean;
}) {
  return (
    <div className="chat-markdown text-sm leading-relaxed break-words">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={{
          code: ({ children, className }) => {
            const language = /language-(\w+)/.exec(className ?? '')?.[1];
            const text = String(children ?? '');
            const isBlock = !!language || text.includes('\n');
            return isBlock ? (
              <CodeBlock
                code={text.replace(/\n$/, '')}
                language={language}
                streaming={streaming}
              />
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
