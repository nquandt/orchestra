import { useEffect, useRef, useState } from "react";
import type { LeadThread, Project } from "@orchestra/orchestra-contract";
import { relTime } from "@orchestra/ui-session/lib/utils.ts";
import type { OrchestraApi } from "./api.ts";
import { chatRowKey } from "./chat-view-model.ts";
import { DEFAULT_LEAD_THREAD_TITLE, groupSharedLeadThreads, leadThreadDisplayTitle, leadThreadStatus, orderLeadThreads, type LeadThreadStatus } from "./session-list-model.ts";

const STATUS_DOT: Record<LeadThreadStatus, string> = {
  "Needs you": "bg-amber-500",
  Failed: "bg-danger",
  Running: "bg-emerald-500",
  Idle: "bg-muted-foreground",
  "Cannot open": "bg-danger",
};

export interface OrchestraSidebarData {
  orderedThreads: LeadThread[];
  sharedThreadsByProject: ReadonlyMap<string, LeadThread[]>;
  unavailableSessionIds: ReadonlySet<string>;
  titleSummaries: ReadonlyMap<string, string>;
  runningSessionCounts: ReadonlyMap<string, number>;
  loaded: boolean;
  loadError: string | null;
}

/** A change of `refreshKey` loads the chat list again (after a rename, a visibility change or an archive). */
export function useOrchestraSidebarData(api: OrchestraApi, projects: Project[] | null, currentUserId: string, refreshKey = 0): OrchestraSidebarData {
  const [leadThreads, setLeadThreads] = useState<Map<string, LeadThread[]>>(new Map());
  const [unavailableSessionIds, setUnavailableSessionIds] = useState<ReadonlySet<string>>(new Set());
  const [titleSummaries, setTitleSummaries] = useState<Map<string, string>>(new Map());
  const [runningSessionCounts, setRunningSessionCounts] = useState<Map<string, number>>(new Map());
  const [loaded, setLoaded] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const titleCache = useRef(new Map<string, string | null>());

  useEffect(() => {
    let live = true;
    if (!projects) return () => { live = false; };
    const activeProjects = projects.filter((project) => project.state === "active");
    setLoaded(false);
    const load = async () => {
      const sandReady = await api.sandAvailable().catch(() => false);
      const results = await Promise.all(activeProjects.map(async (project) => {
        const [threadResult, sessions] = await Promise.all([
          api.leadThreads(project.id, "all").then(
            (threads) => ({ threads, failed: false }),
            () => ({ threads: [] as LeadThread[], failed: true }),
          ),
          sandReady ? api.projectSessions(project.id).catch(() => null) : Promise.resolve(null),
        ]);
        return { projectId: project.id, threads: threadResult.threads, failed: threadResult.failed, sessions };
      }));
      if (!live) return;
      setLeadThreads(new Map(results.map(({ projectId, threads }) => [projectId, threads])));
      setLoadError(results.some(({ failed }) => failed) ? "The chat list did not load." : null);

      const unavailable = new Set<string>();
      const summaries = new Map<string, string>();
      await Promise.all(results.map(async ({ threads, failed, sessions }) => {
        if (failed) return;
        const missingTitles = threads.filter((thread) => thread.title === DEFAULT_LEAD_THREAD_TITLE && !titleCache.current.has(thread.id));
        const titles = await Promise.all(missingTitles.map(async (thread) => {
          try {
            const transcript = await api.leadTranscript(thread.id);
            const firstUser = transcript.items.find((item) => item.kind === "user" && item.text.trim());
            const firstTool = transcript.items.find((item) => item.kind === "tool" && item.summary.trim());
            const summary = firstUser?.kind === "user" ? firstUser.text : firstTool?.kind === "tool" ? firstTool.summary : null;
            titleCache.current.set(thread.id, summary);
            return [thread.id, summary] as const;
          } catch {
            titleCache.current.set(thread.id, null);
            return [thread.id, null] as const;
          }
        }));
        for (const [threadId, summary] of titles) if (summary !== null) summaries.set(threadId, summary);
        if (!sessions) return;
        const visible = new Set(sessions.map((session) => session.id));
        for (const thread of threads) {
          if (thread.ownerUserId !== currentUserId) continue;
          if (thread.state !== "archived" && thread.sessionId && !visible.has(thread.sessionId)) unavailable.add(thread.sessionId);
        }
      }));
      if (!live) return;
      for (const thread of results.flatMap((result) => result.threads)) {
        if (thread.title === DEFAULT_LEAD_THREAD_TITLE && titleCache.current.has(thread.id)) {
          const summary = titleCache.current.get(thread.id);
          if (summary !== null && summary !== undefined) summaries.set(thread.id, summary);
        }
      }
      setUnavailableSessionIds(unavailable);
      setTitleSummaries(summaries);
      setRunningSessionCounts(new Map(results.map(({ projectId, sessions }) => [projectId, sessions?.filter((session) => session.status === "running").length ?? 0])));
      setLoaded(true);
    };
    void load();
    const timer = window.setInterval(() => void load(), 30_000);
    window.addEventListener("focus", load);
    return () => {
      live = false;
      window.clearInterval(timer);
      window.removeEventListener("focus", load);
    };
  }, [api, currentUserId, projects, refreshKey]);

  const activeProjects = projects?.filter((project) => project.state === "active") ?? [];
  // An archived chat leaves the sidebar; its page still opens from a link.
  const allThreads = activeProjects.flatMap((project) => leadThreads.get(project.id) ?? []).filter((thread) => thread.state !== "archived");
  const orderedThreads = orderLeadThreads(allThreads.filter((thread) => thread.ownerUserId === currentUserId), unavailableSessionIds);
  const sharedThreadsByProject = groupSharedLeadThreads(allThreads, currentUserId);
  return { orderedThreads, sharedThreadsByProject, unavailableSessionIds, titleSummaries, runningSessionCounts, loaded, loadError };
}

export function OrchestraLeadThreadEntry({ thread, projectName, active, unavailableSessionIds, firstMessage, collapsed = false, preview = null, onNavigate, onRowFocus, onRowBlur }: {
  thread: LeadThread;
  projectName: string;
  active: boolean;
  unavailableSessionIds: ReadonlySet<string>;
  firstMessage: string | null;
  collapsed?: boolean;
  /** The last message, shown under the row after Space. */
  preview?: string | null;
  onNavigate?: () => void;
  onRowFocus?: (thread: LeadThread, title: string) => void;
  onRowBlur?: (thread: LeadThread, next: EventTarget | null) => void;
}) {
  const status = leadThreadStatus(thread, unavailableSessionIds);
  const timestamp = Date.parse(thread.lastActivityAt);
  const activityTime = Number.isFinite(timestamp) ? relTime(timestamp) : thread.lastActivityAt;
  const title = leadThreadDisplayTitle(thread.title, firstMessage);
  return (
    <li className="min-w-0">
      <a href={`#/projects/${encodeURIComponent(thread.projectId)}/lead/${encodeURIComponent(thread.id)}`}
        aria-current={active ? "page" : undefined}
        aria-label={`${title}, ${status}, ${projectName}`}
        title={`${title} · ${status}`}
        data-chat-row={chatRowKey(thread)}
        onClick={onNavigate}
        onFocus={() => onRowFocus?.(thread, title)}
        onBlur={(event) => onRowBlur?.(thread, event.relatedTarget)}
        className={`block min-w-0 rounded-lg px-2.5 py-2 hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${active ? "bg-accent" : ""} ${collapsed ? "px-1" : ""}`}>
        <div className={`flex min-w-0 items-center gap-2 ${collapsed ? "justify-center" : ""}`}>
          <span aria-hidden="true" className={`size-2 shrink-0 rounded-full ${STATUS_DOT[status]}`} />
          <span className={`min-w-0 flex-1 truncate text-sm font-medium ${collapsed ? "sr-only" : ""}`}>{title}</span>
          {!collapsed && <time className="shrink-0 text-[11px] text-muted-foreground" dateTime={thread.lastActivityAt}>{activityTime}</time>}
        </div>
        <div className={`mt-1 flex min-w-0 items-center justify-between gap-2 pl-4 text-[11px] ${collapsed ? "sr-only" : ""}`}>
          <span className="shrink-0 font-medium text-muted-foreground">{status}</span>
          <span className="min-w-0 truncate text-muted-foreground">{projectName}</span>
        </div>
        {status === "Cannot open" && !collapsed && <p className="mt-1 truncate pl-4 text-[11px] text-danger">This chat cannot be opened</p>}
        {preview !== null && !collapsed && <p aria-live="polite" className="mt-1 line-clamp-3 break-words pl-4 text-[11px] text-muted-foreground">{preview}</p>}
      </a>
    </li>
  );
}
