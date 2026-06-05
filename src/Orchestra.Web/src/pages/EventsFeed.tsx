import { useState, useEffect, useRef, useCallback } from 'react';
import { Link } from '@tanstack/react-router';
import { fetchEvents, subscribeToAllEvents, type JobEventDto } from '../services/api';

// ─── Category definitions ─────────────────────────────────────────────────────

const CATEGORIES: Record<string, { types: string[]; color: string; icon: string }> = {
  job:     { types: ['job.created','job.running','job.completed','job.failed','job.cancelled'], color: '#3b82f6', icon: '🔵' },
  sandbox: { types: ['sandbox.created','sandbox.deleted'], color: '#a855f7', icon: '🟣' },
  agent:   { types: ['agent_start','agent_end','turn_start','turn_end'], color: '#22c55e', icon: '🤖' },
  message: { types: ['message_start','message_end','message_update'], color: '#c9d1d9', icon: '💬' },
  tool:    { types: ['tool_execution_start','tool_execution_end','tool_execution_update'], color: '#f59e0b', icon: '⚙️' },
  task:    { types: ['task.created','task.ready','task.assigned','task.completed','task.failed'], color: '#14b8a6', icon: '📋' },
  error:   { types: ['shim_event','worker_error','agent_log'], color: '#ef4444', icon: '❌' },
};

function categorize(eventType: string): string {
  for (const [cat, { types }] of Object.entries(CATEGORIES)) {
    if (types.includes(eventType) || eventType.startsWith(cat + '.')) return cat;
  }
  return 'other';
}

function categoryColor(eventType: string): string {
  const cat = categorize(eventType);
  return CATEGORIES[cat]?.color ?? '#666';
}

function categoryIcon(eventType: string): string {
  const cat = categorize(eventType);
  return CATEGORIES[cat]?.icon ?? 'ℹ️';
}

// ─── Summary extraction ───────────────────────────────────────────────────────

function summarize(evt: JobEventDto): string {
  try {
    const d = JSON.parse(evt.data);
    switch (evt.eventType) {
      case 'message_update': {
        const delta = d.assistantMessageEvent?.delta || d.delta?.text || '';
        return delta ? `"${delta.slice(0, 60)}${delta.length > 60 ? '…' : ''}"` : '';
      }
      case 'tool_execution_start':
        return d.tool?.name || d.toolName || d.name || '';
      case 'tool_execution_end':
        return d.isError ? '❌ error' : '✓ done';
      case 'agent_end':
        return 'agent completed';
      case 'agent_start':
        return d.model || '';
      case 'shim_event':
        return `${d.event || ''}${d.code !== undefined ? ` code=${d.code}` : ''}`;
      case 'agent_log':
        return (d.message || '').slice(0, 80);
      case 'job.created':
        return (d.prompt || '').slice(0, 60);
      case 'job.running':
        return d.sandboxId ? `sandbox=${String(d.sandboxId).slice(0, 8)}` : '';
      case 'job.failed':
        return d.error || '';
      case 'sandbox.created':
        return d.sandboxId ? String(d.sandboxId).slice(0, 8) : '';
      default:
        return '';
    }
  } catch {
    return '';
  }
}

// ─── Relative time ────────────────────────────────────────────────────────────

function relativeTime(iso: string): string {
  const ms = Date.now() - new Date(iso).getTime();
  if (ms < 5000)  return 'just now';
  if (ms < 60000) return `${Math.floor(ms / 1000)}s ago`;
  if (ms < 3600000) return `${Math.floor(ms / 60000)}m ago`;
  if (ms < 86400000) return `${Math.floor(ms / 3600000)}h ago`;
  return new Date(iso).toLocaleDateString();
}

function absoluteTime(iso: string): string {
  return new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

// ─── Row component ────────────────────────────────────────────────────────────

function EventRow({
  evt,
}: {
  evt: JobEventDto;
}) {
  const [expanded, setExpanded] = useState(false);
  const color = categoryColor(evt.eventType);
  const icon = categoryIcon(evt.eventType);
  const summary = summarize(evt);

  let prettyData = evt.data;
  try { prettyData = JSON.stringify(JSON.parse(evt.data), null, 2); } catch {}

  return (
    <div
      style={{
        borderBottom: '1px solid #21262d',
        padding: '0.35rem 0.5rem',
        cursor: 'pointer',
        fontFamily: 'monospace',
        fontSize: '0.8rem',
        lineHeight: '1.4',
      }}
      onClick={() => setExpanded(e => !e)}
    >
      <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center', flexWrap: 'wrap' }}>
        {/* Timestamp */}
        <span
          style={{ color: '#8b949e', minWidth: '60px', flexShrink: 0 }}
          title={absoluteTime(evt.createdAt)}
        >
          {relativeTime(evt.createdAt)}
        </span>

        {/* Icon + Type badge */}
        <span style={{ flexShrink: 0 }}>{icon}</span>
        <span
          style={{
            color,
            fontWeight: 600,
            minWidth: '180px',
            flexShrink: 0,
          }}
        >
          {evt.eventType}
        </span>

        {/* Job ID */}
        <Link
          to="/jobs/$jobId"
          params={{ jobId: evt.jobId }}
          style={{
            background: 'none',
            border: 'none',
            color: '#58a6ff',
            cursor: 'pointer',
            fontFamily: 'monospace',
            fontSize: '0.8rem',
            padding: 0,
            flexShrink: 0,
            textDecoration: 'underline',
          }}
          title="Open job"
        >
          {evt.jobId}
        </Link>

        {/* Summary */}
        {summary && (
          <span style={{ color: '#8b949e', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {summary}
          </span>
        )}

        {/* Expand indicator */}
        <span style={{ marginLeft: 'auto', color: '#444', flexShrink: 0 }}>
          {expanded ? '▲' : '▼'}
        </span>
      </div>

      {/* Expanded raw data */}
      {expanded && (
        <pre
          style={{
            margin: '0.4rem 0 0 0',
            padding: '0.5rem',
            backgroundColor: '#0d1117',
            borderRadius: '4px',
            overflow: 'auto',
            maxHeight: '300px',
            fontSize: '0.75rem',
            color: '#c9d1d9',
            whiteSpace: 'pre-wrap',
            wordBreak: 'break-all',
          }}
          onClick={e => e.stopPropagation()}
        >
          {prettyData}
        </pre>
      )}
    </div>
  );
}

// ─── Main component ───────────────────────────────────────────────────────────

const CATEGORY_FILTERS = ['All', 'job', 'sandbox', 'agent', 'message', 'tool', 'task', 'error'] as const;

export function EventsFeed() {
  const [events, setEvents] = useState<JobEventDto[]>([]);
  const [categoryFilter, setCategoryFilter] = useState<string>('All');
  const [jobFilter, setJobFilter] = useState<string>('');
  const [search, setSearch] = useState('');
  const [live, setLive] = useState(true);
  const [loading, setLoading] = useState(true);
  const [total, setTotal] = useState(0);
  const containerRef = useRef<HTMLDivElement>(null);

  // Load initial events
  useEffect(() => {
    setLoading(true);
    fetchEvents({ limit: 100 }).then(evts => {
      setEvents(evts);
      setTotal(evts.length);
      setLoading(false);
    });
  }, []);

  // Live subscription
  useEffect(() => {
    if (!live) return;
    let cleanup: (() => void) | undefined;
    subscribeToAllEvents(evt => {
      setEvents(prev => {
        // Deduplicate by id
        if (prev.some(e => e.id === evt.id)) return prev;
        return [evt, ...prev];
      });
      setTotal(t => t + 1);
    }).then(unsub => { cleanup = unsub; });
    return () => { cleanup?.(); };
  }, [live]);

  // Load more
  const loadMore = useCallback(async () => {
    const oldest = events[events.length - 1];
    if (!oldest) return;
    const more = await fetchEvents({ since: '1970-01-01', limit: 100 });
    setEvents(prev => {
      const ids = new Set(prev.map(e => e.id));
      return [...prev, ...more.filter(e => !ids.has(e.id))];
    });
  }, [events]);

  // Filter
  const filtered = events.filter(evt => {
    if (categoryFilter !== 'All' && categorize(evt.eventType) !== categoryFilter) return false;
    if (jobFilter && evt.jobId !== jobFilter) return false;
    if (search) {
      const s = search.toLowerCase();
      if (!evt.eventType.toLowerCase().includes(s) &&
          !evt.jobId.toLowerCase().includes(s) &&
          !evt.data.toLowerCase().includes(s)) return false;
    }
    return true;
  });

  // Unique job IDs for dropdown
  const jobIds = [...new Set(events.map(e => e.jobId))].slice(0, 50);

  return (
    <div>
      {/* Header */}
      <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', marginBottom: '0.75rem', flexWrap: 'wrap' }}>
        <h2 style={{ margin: 0 }}>Events</h2>
        <span style={{ color: '#8b949e', fontSize: '0.85rem' }}>
          {loading ? 'Loading...' : `${filtered.length} of ${total}`}
        </span>
        <div style={{ marginLeft: 'auto', display: 'flex', gap: '0.5rem', alignItems: 'center' }}>
          <button
            onClick={() => setLive(l => !l)}
            style={{
              backgroundColor: live ? '#238636' : '#21262d',
              borderColor: live ? '#238636' : '#444',
              color: '#c9d1d9',
              fontSize: '0.8rem',
            }}
          >
            {live ? '● Live' : '○ Paused'}
          </button>
        </div>
      </div>

      {/* Category filter */}
      <div style={{ display: 'flex', gap: '0.25rem', flexWrap: 'wrap', marginBottom: '0.5rem' }}>
        {CATEGORY_FILTERS.map(cat => (
          <button
            key={cat}
            onClick={() => setCategoryFilter(cat)}
            style={{
              padding: '3px 10px',
              fontSize: '0.78rem',
              backgroundColor: categoryFilter === cat ? '#21262d' : 'transparent',
              borderColor: categoryFilter === cat
                ? (CATEGORIES[cat]?.color ?? '#58a6ff')
                : '#333',
              color: categoryFilter === cat
                ? (CATEGORIES[cat]?.color ?? '#58a6ff')
                : '#8b949e',
              fontWeight: categoryFilter === cat ? 600 : 400,
            }}
          >
            {cat === 'All' ? 'All' : `${CATEGORIES[cat]?.icon ?? ''} ${cat}`}
          </button>
        ))}
      </div>

      {/* Job + Search filters */}
      <div style={{ display: 'flex', gap: '0.5rem', marginBottom: '0.75rem', flexWrap: 'wrap' }}>
        <select
          value={jobFilter}
          onChange={e => setJobFilter(e.target.value)}
          style={{
            padding: '4px 8px', backgroundColor: '#1a1a1a', color: '#c9d1d9',
            border: '1px solid #444', borderRadius: '4px', fontSize: '0.8rem',
          }}
        >
          <option value="">All jobs</option>
          {jobIds.map(id => (
            <option key={id} value={id}>{id}</option>
          ))}
        </select>
        <input
          type="text"
          placeholder="Search events..."
          value={search}
          onChange={e => setSearch(e.target.value)}
          style={{
            flex: 1, padding: '4px 8px', backgroundColor: '#1a1a1a', color: '#c9d1d9',
            border: '1px solid #444', borderRadius: '4px', fontSize: '0.8rem',
            minWidth: '150px',
          }}
        />
      </div>

      {/* Event list */}
      <div
        ref={containerRef}
        style={{
          border: '1px solid #21262d',
          borderRadius: '6px',
          backgroundColor: '#0d1117',
          maxHeight: 'calc(100vh - 280px)',
          overflow: 'auto',
        }}
      >
        {loading && (
          <div style={{ padding: '2rem', textAlign: 'center', color: '#8b949e' }}>Loading events...</div>
        )}
        {!loading && filtered.length === 0 && (
          <div style={{ padding: '2rem', textAlign: 'center', color: '#8b949e' }}>
            No events yet. Submit a job to see activity here.
          </div>
        )}
        {filtered.map(evt => (
          <EventRow key={evt.id} evt={evt} />
        ))}
      </div>

      {/* Load more */}
      {!loading && events.length >= 100 && (
        <div style={{ marginTop: '0.5rem', textAlign: 'center' }}>
          <button onClick={loadMore} style={{ fontSize: '0.85rem' }}>Load more</button>
        </div>
      )}
    </div>
  );
}
