import { useState, useEffect, useCallback } from 'react';
import { Link } from '@tanstack/react-router';
import { Activity, ChevronDown, ChevronUp } from 'lucide-react';
import { fetchEvents, subscribeToAllEvents, type JobEventDto } from '../services/api';
import { cn } from '../lib/cn';
import {
  Alert, Button, Card, EmptyState, Input, LoadingState, PageHeader, Select,
} from '../components/ui';

// ─── Category definitions ─────────────────────────────────────────────────────

// Category → semantic class, so the feed uses the same palette as everything else
// instead of its own seven hex values.
const CATEGORIES: Record<string, { types: string[]; cls: string }> = {
  job:     { types: ['job.created','job.running','job.completed','job.failed','job.cancelled'], cls: 'text-info' },
  sandbox: { types: ['sandbox.created','sandbox.deleted'], cls: 'text-role-tool' },
  agent:   { types: ['agent_start','agent_end','turn_start','turn_end'], cls: 'text-success' },
  message: { types: ['message_start','message_end','message_update'], cls: 'text-foreground' },
  tool:    { types: ['tool_execution_start','tool_execution_end','tool_execution_update'], cls: 'text-warning' },
  task:    { types: ['task.created','task.ready','task.assigned','task.completed','task.failed'], cls: 'text-success' },
  error:   { types: ['shim_event','worker_error','agent_log'], cls: 'text-destructive' },
};

function categorize(eventType: string): string {
  for (const [cat, { types }] of Object.entries(CATEGORIES)) {
    if (types.includes(eventType) || eventType.startsWith(cat + '.')) return cat;
  }
  return 'other';
}

function categoryClass(eventType: string): string {
  return CATEGORIES[categorize(eventType)]?.cls ?? 'text-muted-foreground';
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
        return d.isError ? 'error' : 'done';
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

function EventRow({ evt }: { evt: JobEventDto }) {
  const [expanded, setExpanded] = useState(false);
  const summary = summarize(evt);

  let prettyData = evt.data;
  try {
    prettyData = JSON.stringify(JSON.parse(evt.data), null, 2);
  } catch {
    /* not JSON — show it raw */
  }

  return (
    <div className="border-b border-border/60 font-mono text-xs last:border-b-0">
      <button
        type="button"
        onClick={() => setExpanded((e) => !e)}
        aria-expanded={expanded}
        className="flex w-full flex-wrap items-center gap-2 px-2 py-1.5 text-left transition-colors hover:bg-accent/40"
      >
        <span
          className="w-16 shrink-0 text-muted-foreground"
          title={absoluteTime(evt.createdAt)}
        >
          {relativeTime(evt.createdAt)}
        </span>
        <span className={cn('w-48 shrink-0 font-semibold', categoryClass(evt.eventType))}>
          {evt.eventType}
        </span>
        <Link
          to="/jobs/$jobId"
          params={{ jobId: evt.jobId }}
          title="Open job"
          onClick={(e) => e.stopPropagation()}
          className="shrink-0 text-primary hover:underline"
        >
          {evt.jobId.slice(0, 12)}
        </Link>
        {summary && <span className="truncate text-muted-foreground">{summary}</span>}
        <span className="ml-auto shrink-0 text-muted-foreground/50">
          {expanded ? <ChevronUp className="size-3.5" /> : <ChevronDown className="size-3.5" />}
        </span>
      </button>

      {expanded && (
        <pre className="mx-2 mb-2 max-h-72 overflow-auto whitespace-pre-wrap break-all rounded-md bg-background p-2 text-[0.7rem] leading-relaxed">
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
  const [error, setError] = useState<string | null>(null);

  // Load initial events. `fetchEvents` now throws rather than returning [] on
  // failure, so a broken feed reads as an error instead of as "no activity".
  useEffect(() => {
    setLoading(true);
    fetchEvents({ limit: 100 })
      .then((evts) => {
        setEvents(evts);
        setTotal(evts.length);
      })
      .catch((e) => setError(e instanceof Error ? e.message : String(e)))
      .finally(() => setLoading(false));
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
    if (events.length === 0) return;
    try {
      const more = await fetchEvents({ since: '1970-01-01', limit: 100 });
      setEvents((prev) => {
        const ids = new Set(prev.map((e) => e.id));
        return [...prev, ...more.filter((e) => !ids.has(e.id))];
      });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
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
    <>
      <PageHeader
        title="Events"
        description={
          loading ? 'Loading…' : `Showing ${filtered.length} of ${total} events`
        }
        actions={
          <Button
            variant={live ? 'success' : 'outline'}
            size="sm"
            onClick={() => setLive((l) => !l)}
          >
            {live ? '● Live' : '○ Paused'}
          </Button>
        }
      />

      {error && (
        <Alert className="mb-4" title="Could not load events" onDismiss={() => setError(null)}>
          {error}
        </Alert>
      )}

      {/*
        Every row here is filtered per event by job readability (ADR-18): before
        access-control phase 6 this feed was filtered per tenant, which made it the
        way around every other rule — a colleague's private transcript scrolled
        past in plain sight. Nothing in this component enforces that; it is the
        server's job, and this comment exists so nobody adds a "show everything"
        toggle believing it would be a client-side convenience.
      */}

      <div className="mb-2 flex flex-wrap gap-1">
        {CATEGORY_FILTERS.map((cat) => (
          <button
            key={cat}
            onClick={() => setCategoryFilter(cat)}
            className={cn(
              'rounded-full border px-2.5 py-1 text-xs transition-colors',
              categoryFilter === cat
                ? cn('border-current font-semibold', CATEGORIES[cat]?.cls ?? 'text-primary')
                : 'border-border text-muted-foreground hover:border-ring/40 hover:text-foreground',
            )}
          >
            {cat}
          </button>
        ))}
      </div>

      <div className="mb-3 flex flex-wrap gap-2">
        <Select
          value={jobFilter}
          onChange={(e) => setJobFilter(e.target.value)}
          className="w-52"
        >
          <option value="">All jobs</option>
          {jobIds.map((id) => (
            <option key={id} value={id}>
              {id}
            </option>
          ))}
        </Select>
        <Input
          type="search"
          placeholder="Search events…"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          className="min-w-40 flex-1"
        />
      </div>

      <Card className="max-h-[calc(100dvh-16rem)] overflow-auto">
        {loading && <LoadingState label="Loading events…" />}
        {!loading && filtered.length === 0 && (
          <EmptyState
            className="border-0"
            icon={<Activity />}
            title={events.length === 0 ? 'No events yet' : 'No events match these filters'}
            description={
              events.length === 0
                ? 'Start a job or a session and its activity appears here.'
                : 'Try a different category, job, or search term.'
            }
          />
        )}
        {filtered.map((evt) => (
          <EventRow key={evt.id} evt={evt} />
        ))}
      </Card>

      {!loading && events.length >= 100 && (
        <div className="mt-3 text-center">
          <Button variant="outline" size="sm" onClick={loadMore}>
            Load more
          </Button>
        </div>
      )}
    </>
  );
}
