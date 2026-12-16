import { useMemo, useState, type ReactNode } from "react";
import type { Density, LeadThread } from "@orchestra/orchestra-contract";
import { EmptyState } from "@orchestra/ui-session/components/app-state.tsx";
import { Avatar } from "@orchestra/ui-session/components/ui/avatar.tsx";
import { FilterButton } from "@orchestra/ui-session/components/ui/filter-button.tsx";
import { KeyCap } from "@orchestra/ui-session/components/ui/key-cap.tsx";
import { MenuItem } from "@orchestra/ui-session/components/ui/menu.tsx";
import { SegmentedGroup } from "@orchestra/ui-session/components/ui/segmented-group.tsx";
import { Status, type StatusState } from "@orchestra/ui-session/components/ui/status.tsx";
import { Box, Check, Folder, ListFilter, LockKeyhole, Play, Search, UsersRound, Zap, type LucideIcon } from "lucide-react";
import { relTime } from "@orchestra/ui-session/lib/utils.ts";
import { chatRowKey } from "./chat-view-model.ts";
import { leadThreadDisplayTitle, leadThreadStatus, orderLeadThreads, type LeadThreadStatus } from "./session-list-model.ts";
import type { OrchestraSidebarData } from "./session-list.tsx";
import { threadKindLabel } from "./thread-kind.ts";

/**
 * What a list of thread rows needs from the shell: thread data, project names, hidden rows, preview text and row hooks.
 */
export interface ThreadListContext {
  data: OrchestraSidebarData;
  projectNames: ReadonlyMap<string, string>;
  hiddenKeys: ReadonlySet<string>;
  preview: { key: string; text: string } | null;
  onRowFocus: (thread: LeadThread, title: string) => void;
  onRowBlur: (thread: LeadThread, next: EventTarget | null) => void;
  onPrefetch: (thread: LeadThread) => void;
  /** The person's row density (My preferences, the default); a project page passes its project's value. */
  density: Density;
}

/** The thread of the second pane (from 1920 px): its row is marked, and a click on a row opens that thread there. */
export interface ThreadPaneControl {
  selectedId: string | null;
  open: (thread: LeadThread) => void;
}

export type ThreadKindFilter = "all" | "quick" | "work" | "run";

export interface ThreadFilters {
  kind: ThreadKindFilter;
  status: string | null;
  projectId: string | null;
  query?: string;
  startedBy?: string | null;
  visibility?: string | null;
}

const THREAD_STATUS_OPTIONS = ["Needs you", "Running", "Failed", "Cannot open", "Done", "Settled"] as const;

/** Apply list filters in the browser; the thread-list API has no matching filter parameters yet. */
export function filterThreads(threads: readonly LeadThread[], context: ThreadListContext, filters: ThreadFilters): LeadThread[] {
  const query = filters.query?.trim().toLowerCase() ?? "";
  return threads.filter((thread) => {
    if (filters.kind === "run" && thread.children.length === 0) return false;
    if ((filters.kind === "quick" || filters.kind === "work") && thread.kind !== filters.kind) return false;
    if (filters.status && threadStatusPresentation(thread, context).label !== filters.status) return false;
    if (filters.projectId && thread.projectId !== filters.projectId) return false;
    if (filters.startedBy && thread.ownerName !== filters.startedBy) return false;
    if (filters.visibility && thread.visibility !== filters.visibility) return false;
    if (query) {
      const title = leadThreadDisplayTitle(thread.title, context.data.titleSummaries.get(thread.id) ?? null);
      const searchable = `${title} ${context.projectNames.get(thread.projectId) ?? "Project"} ${thread.ownerName} ${threadStatusPresentation(thread, context).label}`.toLowerCase();
      if (!searchable.includes(query)) return false;
    }
    return true;
  });
}

/** Thread rows. The My threads toolbar is optional; Start shows the same plain rows without list-only filters. */
export function ThreadList({ threads, context, label, empty, density = context.density, pane = null, showFilters = false }: {
  threads: readonly LeadThread[];
  context: ThreadListContext;
  label: string;
  empty: string;
  density?: Density;
  pane?: ThreadPaneControl | null;
  showFilters?: boolean;
}) {
  const [kind, setKind] = useState<ThreadKindFilter>("all");
  const [status, setStatus] = useState<string | null>(null);
  const [projectId, setProjectId] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const base = threads.filter((thread) => !context.hiddenKeys.has(chatRowKey(thread)));
  const projects = [...new Set(base.map((thread) => thread.projectId))]
    .map((id) => ({ id, name: context.projectNames.get(id) ?? "Project" }))
    .sort((a, b) => a.name.localeCompare(b.name));
  const visible = useMemo(() => filterThreads(base, context, { kind, status, projectId, query }), [base, context, kind, status, projectId, query]);

  if (context.data.loadError && visible.length === 0) return <p role="status" className="text-xs text-danger">{context.data.loadError}</p>;
  return (
    <div className="flex min-w-0 flex-col gap-3">
      {showFilters && <div className="flex min-w-0 flex-wrap items-center gap-1">
        <SegmentedGroup aria-label="Thread kind" value={kind} onChange={(value) => setKind(value as ThreadKindFilter)} options={[
          { value: "all", label: "All" },
          { value: "quick", label: "Quick", icon: <Zap /> },
          { value: "work", label: "Work", icon: <Box /> },
        ]} />
        <ThreadFilterButton label="State" icon={ListFilter} value={status} onClear={() => setStatus(null)}>
          {(close) => <>
            <MenuItem onClick={() => { setStatus(null); close(); }}>Any state</MenuItem>
            {THREAD_STATUS_OPTIONS.map((choice) => <MenuItem key={choice} onClick={() => { setStatus(choice); close(); }}>{status === choice && <Check />}{choice}</MenuItem>)}
          </>}
        </ThreadFilterButton>
        <ThreadFilterButton label="Project" icon={Folder} value={projectId ? context.projectNames.get(projectId) ?? "Project" : null} onClear={() => setProjectId(null)}>
          {(close) => <>
            <MenuItem onClick={() => { setProjectId(null); close(); }}>All projects</MenuItem>
            {projects.map((project) => <MenuItem key={project.id} onClick={() => { setProjectId(project.id); close(); }}>{projectId === project.id && <Check />}{project.name}</MenuItem>)}
          </>}
        </ThreadFilterButton>
        <span className="flex-1" />
        <label className="field-focus flex h-7 w-60 shrink-0 items-center gap-2 rounded-md border border-input bg-field px-2">
          <Search className="size-3.5 shrink-0 text-faint" />
          <input aria-label="Search threads" placeholder="Search threads" value={query} onChange={(event) => setQuery(event.target.value)}
            className="min-w-0 flex-1 bg-transparent text-xs outline-none placeholder:text-faint" />
          <KeyCap>/</KeyCap>
        </label>
      </div>}
      {visible.length === 0
        ? <EmptyState className="text-left text-sm">{context.data.loaded ? (showFilters && (kind !== "all" || status || projectId || query) ? "No threads match these filters." : empty) : "Loading threads…"}</EmptyState>
        : <ul data-chat-list aria-label={label} className="divide-y divide-border">
          {visible.map((thread) => <ThreadRow key={chatRowKey(thread)} thread={thread} context={context} density={density} pane={pane} />)}
        </ul>}
    </div>
  );
}

/** The threads of one project: combine own and shared threads, then filter the result locally. */
export function ProjectThreadList({ projectId, context, density = context.density, pane = null }: { projectId: string; context: ThreadListContext; density?: Density; pane?: ThreadPaneControl | null }) {
  const [kind, setKind] = useState<ThreadKindFilter>("all");
  const [status, setStatus] = useState<string | null>(null);
  const [startedBy, setStartedBy] = useState<string | null>(null);
  const [visibility, setVisibility] = useState<string | null>(null);
  const own = context.data.orderedThreads.filter((thread) => thread.projectId === projectId);
  const shared = context.data.sharedThreadsByProject.get(projectId) ?? [];
  const allThreads = [...own, ...shared].filter((thread) => !context.hiddenKeys.has(chatRowKey(thread)));
  const ordered = useMemo(() => orderLeadThreads(allThreads, context.data.unavailableSessionIds, context.data.sessionStates), [allThreads, context.data.unavailableSessionIds, context.data.sessionStates]);
  const visible = useMemo(() => filterThreads(ordered, context, { kind, status, projectId, startedBy, visibility }), [ordered, context, kind, status, projectId, startedBy, visibility]);
  const starters = [...new Set(allThreads.map((thread) => thread.ownerName))].sort((a, b) => a.localeCompare(b));

  if (context.data.loadError && visible.length === 0) return <p role="status" className="text-xs text-danger">{context.data.loadError}</p>;
  return (
    <div className="flex min-w-0 flex-col gap-4">
      <div className="flex min-w-0 flex-wrap items-center gap-1">
        <SegmentedGroup aria-label="Thread kind" value={kind} onChange={(value) => setKind(value as ThreadKindFilter)} options={[
          { value: "all", label: "All" },
          { value: "quick", label: "Quick", icon: <Zap /> },
          { value: "work", label: "Work", icon: <Box /> },
          { value: "run", label: "Run", icon: <Play /> },
        ]} />
        <ThreadFilterButton label="State" icon={ListFilter} value={status} onClear={() => setStatus(null)}>
          {(close) => <>
            <MenuItem onClick={() => { setStatus(null); close(); }}>Any state</MenuItem>
            {THREAD_STATUS_OPTIONS.map((choice) => <MenuItem key={choice} onClick={() => { setStatus(choice); close(); }}>{status === choice && <Check />}{choice}</MenuItem>)}
          </>}
        </ThreadFilterButton>
        <ThreadFilterButton label="Started by" icon={UsersRound} value={startedBy} onClear={() => setStartedBy(null)}>
          {(close) => <>
            <MenuItem onClick={() => { setStartedBy(null); close(); }}>Anyone</MenuItem>
            {starters.map((name) => <MenuItem key={name} onClick={() => { setStartedBy(name); close(); }}>{startedBy === name && <Check />}{name}</MenuItem>)}
          </>}
        </ThreadFilterButton>
        <ThreadFilterButton label="Visible to" icon={LockKeyhole} value={visibility === null ? null : visibility === "project" ? "Project" : "Private"} onClear={() => setVisibility(null)}>
          {(close) => <>
            <MenuItem onClick={() => { setVisibility(null); close(); }}>Anyone</MenuItem>
            <MenuItem onClick={() => { setVisibility("project"); close(); }}><UsersRound />Project</MenuItem>
            <MenuItem onClick={() => { setVisibility("private"); close(); }}><LockKeyhole />Private</MenuItem>
          </>}
        </ThreadFilterButton>
      </div>
      {visible.length === 0
        ? <EmptyState className="text-left text-sm">{context.data.loaded ? (kind !== "all" || status || startedBy || visibility ? "No threads match these filters." : "No threads in this project yet.") : "Loading threads…"}</EmptyState>
        : <div className="scrollbar-thin gutter-stable min-w-0 overflow-x-auto">
          <div className="min-w-[730px]">
            <div className="grid h-8 grid-cols-[14px_minmax(0,1fr)_64px_88px_120px_64px_104px] items-center gap-2 px-2 type-meta text-faint" aria-hidden="true">
              <span />
              <span>Title</span>
              <span>Kind</span>
              <span>Visible to</span>
              <span>Started by</span>
              <span className="text-right">Updated</span>
              <span>Status</span>
            </div>
            <ul aria-label="Project threads" className="divide-y divide-border">
              {visible.map((thread) => <ThreadRow key={chatRowKey(thread)} thread={thread} context={context} density={density} pane={pane} format="project" />)}
            </ul>
          </div>
        </div>}
    </div>
  );
}

function ThreadRow({ thread, context, density, pane, format = "list" }: {
  thread: LeadThread;
  context: ThreadListContext;
  density: Density;
  pane: ThreadPaneControl | null;
  format?: "list" | "project";
}) {
  const result = threadStatusPresentation(thread, context);
  const timestamp = Date.parse(thread.lastActivityAt);
  const activityTime = Number.isFinite(timestamp) ? relTime(timestamp) : thread.lastActivityAt;
  const title = leadThreadDisplayTitle(thread.title, context.data.titleSummaries.get(thread.id) ?? null);
  const projectName = context.projectNames.get(thread.projectId) ?? "Project";
  const active = pane?.selectedId === thread.id;
  const preview = context.preview?.key === chatRowKey(thread) ? context.preview.text : null;
  const kindLabel = thread.children.length > 0 ? "Run" : threadKindLabel(thread);

  return (
    <li className="min-w-0">
      <a href={`#/projects/${encodeURIComponent(thread.projectId)}/threads/${encodeURIComponent(thread.id)}`}
        aria-current={active ? "page" : undefined}
        aria-label={`${title}, ${result.label}, ${kindLabel} thread, ${projectName}`}
        title={`${title} · ${result.label}`}
        data-chat-row={chatRowKey(thread)}
        onClick={(event) => {
          if (pane && event.button === 0 && !event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey) {
            event.preventDefault();
            pane.open(thread);
          }
        }}
        onPointerEnter={() => context.onPrefetch(thread)}
        onFocus={() => { context.onPrefetch(thread); context.onRowFocus(thread, title); }}
        onBlur={(event) => context.onRowBlur(thread, event.relatedTarget)}
        className={format === "project"
          ? "grid min-h-9 grid-cols-[14px_minmax(0,1fr)_64px_88px_120px_64px_104px] items-center gap-2 px-2 text-[13px] hover:bg-accent/60 focus-inset"
          : `flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 px-3 ${density === "compact" ? "py-1.5" : "py-2"} hover:bg-accent/60 focus-inset ${active ? "bg-selection" : ""}`}>
        <Status state={result.state} label={result.label} glyphOnly />
        {format === "project" ? <>
          <span className="min-w-0 truncate">{title}</span>
          <span className="inline-flex w-16 items-center gap-1 text-xs text-muted-foreground">
            {kindLabel === "Run" ? <Play className="size-3 shrink-0" /> : kindLabel === "Quick" ? <Zap className="size-3 shrink-0" /> : <Box className="size-3 shrink-0" />}
            {kindLabel}
          </span>
          <span className="inline-flex w-[88px] items-center gap-1 text-xs text-muted-foreground">
            {thread.visibility === "project" ? <UsersRound className="size-3 shrink-0" /> : <LockKeyhole className="size-3 shrink-0" />}
            {thread.visibility === "project" ? "Project" : "Private"}
          </span>
          <span className="flex w-[120px] min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
            <Avatar kind="person" size="sm" initials={thread.ownerName.split(/\s+/).slice(0, 2).map((part) => part[0] ?? "").join("").toUpperCase()} label={thread.ownerName} />
            <span className="truncate">{thread.ownerName}</span>
          </span>
          <time className="w-16 text-right text-xs text-faint" dateTime={thread.lastActivityAt}>{activityTime}</time>
          <Status state={result.state} label={result.label} className="w-[104px]" />
        </> : <>
          <span className="min-w-0 flex-1">
            <span className="block truncate text-[13px] font-medium">{title}</span>
            <span className="block truncate text-xs text-muted-foreground">{projectName} · {threadKindLabel(thread)}</span>
          </span>
          <span className="flex w-28 shrink-0 flex-col items-end gap-0.5">
            <time className="text-xs text-faint" dateTime={thread.lastActivityAt}>{activityTime}</time>
            <Status state={result.state} label={result.label} />
          </span>
        </>}
        {preview !== null && <span aria-live="polite" className="basis-full mt-1 line-clamp-3 min-w-0 break-words pl-5 text-xs text-muted-foreground">{preview}</span>}
      </a>
    </li>
  );
}

function threadStatusPresentation(thread: LeadThread, context: ThreadListContext): { state: StatusState; label: string } {
  const status: LeadThreadStatus = leadThreadStatus(thread, context.data.unavailableSessionIds, context.data.sessionStates);
  switch (status) {
    case "Needs you": return { state: "needsYou", label: status };
    case "Running": return { state: "running", label: status };
    case "Failed": return { state: "failed", label: status };
    case "Cannot open": return { state: "failed", label: status };
    case "Idle": {
      const session = thread.sessionId ? context.data.sessionStates.get(thread.sessionId) : null;
      return thread.state === "archived" || session?.status === "archived"
        ? { state: "done", label: "Done" }
        : { state: "settled", label: "Settled" };
    }
  }
}

function ThreadFilterButton({ label, icon, value, onClear, children }: {
  label: string;
  icon: LucideIcon;
  value: string | null;
  onClear: () => void;
  children: (close: () => void) => ReactNode;
}) {
  return value === null
    ? <FilterButton label={label} icon={icon}>{children}</FilterButton>
    : <FilterButton label={label} icon={icon} value={value} onClear={onClear}>{children}</FilterButton>;
}
