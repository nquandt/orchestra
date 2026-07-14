import { useEffect, useMemo, useRef } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import type { TranscriptMessage } from '@orchestra/agent-client/remote';

/** Assistant markdown, styled to sit inside the chat bubble (tight margins, dark-theme code). */
function Markdown({ content }: { content: string }) {
  return (
    <div className="chat-markdown" style={{ lineHeight: 1.5, fontSize: '0.9rem', wordBreak: 'break-word' }}>
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={{
          code: (props) => {
            const { children, className } = props;
            const isBlock = /language-/.test(className ?? '') || String(children).includes('\n');
            return isBlock ? (
              <pre style={{ backgroundColor: '#161b22', border: '1px solid #30363d', borderRadius: 6, padding: '0.6rem', overflow: 'auto', fontSize: '0.8rem' }}>
                <code>{children}</code>
              </pre>
            ) : (
              <code style={{ backgroundColor: '#161b22', borderRadius: 3, padding: '1px 4px', fontSize: '0.82em' }}>{children}</code>
            );
          },
          a: ({ href, children }) => (
            <a href={href} target="_blank" rel="noreferrer" style={{ color: '#58a6ff' }}>{children}</a>
          ),
          table: ({ children }) => (
            <div style={{ overflowX: 'auto' }}>
              <table style={{ borderCollapse: 'collapse' }} className="md-table">{children}</table>
            </div>
          ),
        }}
      >
        {content}
      </ReactMarkdown>
    </div>
  );
}

function redactSecrets(text: string): string {
  return text
    .replace(/github_pat_[A-Za-z0-9_]+/g, 'github_pat_[REDACTED]')
    .replace(/ghp_[A-Za-z0-9]+/g, 'ghp_[REDACTED]')
    .replace(/https:\/\/x-access-token:[^@\s/]+@/gi, 'https://x-access-token:[REDACTED]@')
    .replace(/https:\/\/pat:[^@\s/]+@/gi, 'https://pat:[REDACTED]@');
}

/**
 * Renders a TranscriptState message list (built by the shared
 * @orchestra/agent-client event-reducer) as the chat feed. Used by the
 * session detail page; JobView migrates here per agent-clients.md.
 */
export function TranscriptFeed({
  messages,
  showLogs,
  emptyText,
}: {
  messages: TranscriptMessage[];
  showLogs: boolean;
  emptyText: string;
}) {
  const feedRef = useRef<HTMLDivElement>(null);

  const visible = useMemo(
    () => (showLogs ? messages : messages.filter((m) => m.role !== 'log')),
    [messages, showLogs],
  );

  // Auto-scroll on new content, including streaming deltas.
  const scrollKey = useMemo(
    () => visible.map((m) => `${m.content.length}:${m.isStreaming ? 1 : 0}`).join('|'),
    [visible],
  );
  useEffect(() => {
    if (feedRef.current) feedRef.current.scrollTop = feedRef.current.scrollHeight;
  }, [scrollKey]);

  return (
    <div ref={feedRef} style={{ flex: 1, minHeight: 0, overflow: 'auto', padding: '0.75rem 0', display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
      {visible.length === 0 && (
        <div style={{ color: '#666', textAlign: 'center', padding: '2rem' }}>{emptyText}</div>
      )}
      {visible.map((msg) => (
        <div key={msg.id} style={{ display: 'flex', gap: '0.5rem' }}>
          <div style={{
            width: 28, height: 28, borderRadius: '50%', flexShrink: 0,
            display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: '0.85rem',
            backgroundColor: msg.role === 'user' ? '#1f6feb' : msg.role === 'assistant' ? '#238636'
              : msg.role === 'tool' ? '#6e40c9' : msg.role === 'log' ? '#444' : '#333',
          }}>
            {msg.role === 'user' ? '👤' : msg.role === 'assistant' ? '🤖' : msg.role === 'tool' ? '⚙️' : msg.role === 'log' ? '📋' : 'ℹ️'}
          </div>
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ fontSize: '0.75rem', color: '#8b949e', marginBottom: 2 }}>
              <span style={{ fontWeight: 600, color: '#c9d1d9' }}>
                {msg.role === 'user' ? 'You' : msg.role === 'assistant' ? 'Agent' : msg.role === 'tool' ? msg.toolName : msg.role === 'log' ? 'Worker' : 'System'}
              </span>
              {msg.role === 'user' && msg.origin && <span> · from {msg.origin}</span>}
              {msg.model && <span> · {msg.model}</span>}
              {msg.isStreaming && <span style={{ color: '#f59e0b' }}> ●</span>}
            </div>
            {msg.role === 'tool' ? (
              <div style={{ backgroundColor: '#161b22', border: '1px solid #30363d', borderRadius: 6, padding: '0.5rem', fontSize: '0.8rem', fontFamily: 'monospace' }}>
                {msg.toolArgs && <div style={{ color: '#8b949e', marginBottom: 4, fontSize: '0.75rem' }}>{msg.toolArgs.slice(0, 200)}</div>}
                <pre style={{ margin: 0, whiteSpace: 'pre-wrap', wordBreak: 'break-word', color: msg.isError ? '#f85149' : '#c9d1d9', maxHeight: 200, overflow: 'auto' }}>
                  {msg.content.slice(0, 2000)}{msg.content.length > 2000 ? '\n...' : ''}
                </pre>
              </div>
            ) : msg.role === 'log' ? (
              <div style={{
                color: msg.logLevel === 'error' ? '#f85149' : '#6e7681',
                fontFamily: 'monospace', fontSize: '0.78rem',
                whiteSpace: 'pre-wrap', wordBreak: 'break-word',
              }}>{redactSecrets(msg.content)}</div>
            ) : msg.role === 'system' ? (
              <div style={{ color: '#8b949e', fontStyle: 'italic', fontSize: '0.85rem' }}>{redactSecrets(msg.content)}</div>
            ) : msg.role === 'assistant' ? (
              <div>
                <Markdown content={msg.content} />
                {msg.isStreaming && <span style={{ display: 'inline-block', width: 2, height: '1em', backgroundColor: '#58a6ff', animation: 'blink 1s infinite', verticalAlign: 'text-bottom', marginLeft: 1 }} />}
              </div>
            ) : (
              <div style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-word', lineHeight: 1.5, fontSize: '0.9rem' }}>
                {msg.content}
              </div>
            )}
          </div>
        </div>
      ))}
    </div>
  );
}
