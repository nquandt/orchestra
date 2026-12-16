import { useMemo } from "react";
import { useQueries, useQuery } from "@tanstack/react-query";
import type { Density, LeadThread, Project } from "@orchestra/orchestra-contract";
import { relTime } from "@orchestra/ui-session/lib/utils.ts";
import type { OrchestraApi } from "./api.ts";
import { RAIL_DOT, RAIL_MARK } from "./rail.ts";
import { chatRowKey, visibleTranscriptItem, type LeadSessionState } from "./chat-view-model.ts";
import type { TranscriptCache } from "./cache.ts";
import { sandStatusQuery, sessionsQuery, threadsQuery, threadTranscriptQuery } from "./queries.ts";
import { threadKindLabel } from "./thread-kind.ts";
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
  /** The Sand state of the person's own lead sessions, by session ID: the same input as the chat header. */
  sessionStates: ReadonlyMap<string, LeadSessionState>;
  titleSummaries: ReadonlyMap<string, string>;
  runningSessionCounts: ReadonlyMap<string, number>;
  loaded: boolean;
  loadError: string | null;
}

/**
 * The chats of the sidebar, from the query cache: each active project's chat list and the person's Sand sessions. The
 * chat page reads the same entries (and the live stream writes the session state into them), so a row and the header
 * of its open chat show the same state.
 */
export function useOrchestraSidebarData(api: OrchestraApi, projects: Project[] | null, currentUserId: string): OrchestraSidebarData {
  const activeProjects = useMemo(() => projects?.filter((project) => project.state === "active") ?? [], [projects]);
  const sandReady = useQuery(sandStatusQuery(api)).data === true;
  const threadResults = useQueries({ queries: activeProjects.map((project) => threadsQuery(api, project.id)) });
  const sessionResults = useQueries({ queries: activeProjects.map((project) => ({ ...sessionsQuery(api, project.id), enabled: sandReady })) });
  // An archived chat leaves the sidebar; its page still opens from a link.
  const allThreads = activeProjects.flatMap((_project, index) => threadResults[index]?.data ?? []).filter((thread) => thread.state !== "archived");
  // A chat with no title shows the person's request; from an older server, which does not send it, the first message
  // of the transcript cache that the chat page reads too.
  const untitled = allThreads.filter((thread) => thread.title === DEFAULT_LEAD_THREAD_TITLE && thread.initialPrompt === undefined);
  const transcripts = useQueries({
    queries: untitled.map((thread) => ({ ...threadTranscriptQuery(api, thread.id), staleTime: Number.POSITIVE_INFINITY, refetchOnWindowFocus: false })),
  });

  const unavailableSessionIds = new Set<string>();
  const sessionStates = new Map<string, LeadSessionState>();
  const runningSessionCounts = new Map<string, number>();
  activeProjects.forEach((project, index) => {
    const sessions = sandReady ? sessionResults[index]?.data : undefined;
    runningSessionCounts.set(project.id, sessions?.filter((session) => session.status === "running").length ?? 0);
    const threads = threadResults[index]?.data;
    if (!sessions || !threads) return;
    const byId = new Map(sessions.map((session) => [session.id, session] as const));
    for (const thread of threads) {
      if (thread.ownerUserId !== currentUserId || !thread.sessionId) continue;
      const session = byId.get(thread.sessionId);
      if (session) sessionStates.set(thread.sessionId, { status: session.status, attention: session.attention });
      else if (thread.state !== "archived") unavailableSessionIds.add(thread.sessionId);
    }
  });
  const titleSummaries = new Map<string, string>();
  for (const thread of allThreads) {
    if (thread.title === DEFAULT_LEAD_THREAD_TITLE && thread.initialPrompt?.trim()) titleSummaries.set(thread.id, thread.initialPrompt);
  }
  untitled.forEach((thread, index) => {
    const summary = firstMessageOf(transcripts[index]?.data);
    if (summary !== null) titleSummaries.set(thread.id, summary);
  });
  const orderedThreads = orderLeadThreads(allThreads.filter((thread) => thread.ownerUserId === currentUserId), unavailableSessionIds, sessionStates);
  const sharedThreadsByProject = groupSharedLeadThreads(allThreads, currentUserId);
  const loaded = projects !== null && threadResults.every((result) => result.data !== undefined || result.isError);
  const loadError = threadResults.some((result) => result.isError && result.data === undefined) ? "The thread list did not load." : null;
  return { orderedThreads, sharedThreadsByProject, unavailableSessionIds, sessionStates, titleSummaries, runningSessionCounts, loaded, loadError };
}

/**
 * The first message of a transcript (a person's text, else a tool's summary): the title of a chat with none. The
 * lead's role prompt counts only with the person's request in it.
 */
function firstMessageOf(transcript: TranscriptCache | undefined): string | null {
  if (!transcript) return null;
  const firstUser = transcript.items.map(visibleTranscriptItem).find((item) => item?.kind === "user" && item.text.trim());
  if (firstUser?.kind === "user") return firstUser.text;
  const firstTool = transcript.items.find((item) => item.kind === "tool" && item.summary.trim());
  return firstTool?.kind === "tool" ? firstTool.summary : null;
}

export function OrchestraLeadThreadEntry({ thread, projectName, active, unavailableSessionIds, sessionStates, firstMessage, collapsed = false, density = "comfortable", preview = null, onNavigate, onOpen, onRowFocus, onRowBlur, onPrefetch }: {
  thread: LeadThread;
  projectName: string;
  active: boolean;
  unavailableSessionIds: ReadonlySet<string>;
  sessionStates?: ReadonlyMap<string, LeadSessionState>;
  firstMessage: string | null;
  collapsed?: boolean;
  /** Comfortable: two lines (title and time; state, kind and project). Compact: one line (My preferences, Density). */
  density?: Density;
  /** The last message, shown under the row after Space. */
  preview?: string | null;
  onNavigate?: () => void;
  /**
   * Opens the thread in place of the link (the second pane of a list, from 1920 px). A click with Ctrl, Cmd, Shift or
   * Alt, or another button, still follows the link: the thread page, in a new tab or window.
   */
  onOpen?: (thread: LeadThread) => void;
  onRowFocus?: (thread: LeadThread, title: string) => void;
  onRowBlur?: (thread: LeadThread, next: EventTarget | null) => void;
  /** Loads the chat's data before the click (hover, focus, j/k). */
  onPrefetch?: (thread: LeadThread) => void;
}) {
  const status = leadThreadStatus(thread, unavailableSessionIds, sessionStates);
  const timestamp = Date.parse(thread.lastActivityAt);
  const activityTime = Number.isFinite(timestamp) ? relTime(timestamp) : thread.lastActivityAt;
  const title = leadThreadDisplayTitle(thread.title, firstMessage);
  return (
    <li className="min-w-0">
      <a href={`#/projects/${encodeURIComponent(thread.projectId)}/threads/${encodeURIComponent(thread.id)}`}
        aria-current={active ? "page" : undefined}
        aria-label={`${title}, ${status}, ${threadKindLabel(thread)} thread, ${projectName}`}
        title={`${title} · ${status}`}
        data-chat-row={chatRowKey(thread)}
        onClick={(event) => {
          if (onOpen && event.button === 0 && !event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey) {
            event.preventDefault();
            onOpen(thread);
          }
          onNavigate?.();
        }}
        onPointerEnter={() => onPrefetch?.(thread)}
        onFocus={() => { onPrefetch?.(thread); onRowFocus?.(thread, title); }}
        onBlur={(event) => onRowBlur?.(thread, event.relatedTarget)}
        className={collapsed
          // The rail: one square per chat, the initial of its title, its state as a corner dot; the title is the tooltip.
          ? `relative mx-auto flex size-10 items-center justify-center rounded-md hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${active ? "bg-accent" : ""}`
          // A list row: a plain row, a hairline between rows (the list's divide-y) and a hover background.
          : `block min-w-0 px-3 ${density === "compact" ? "py-1.5" : "py-2"} hover:bg-accent/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring ${active ? "bg-accent" : ""}`}>
        {collapsed ? <>
          <span aria-hidden="true" className={`${RAIL_MARK} relative text-xs font-semibold ${active ? "bg-background text-foreground" : "bg-muted text-muted-foreground"}`}>
            {railInitial(title)}
            <span className={`${RAIL_DOT} ${STATUS_DOT[status]}`} />
          </span>
        </> : density === "compact" ? <>
          <div className="flex min-w-0 items-center gap-2">
            <span aria-hidden="true" className={`size-2 shrink-0 rounded-full ${STATUS_DOT[status]}`} />
            <span className="min-w-0 flex-1 truncate text-sm font-medium">{title}</span>
            <span className="shrink-0 text-[11px] text-muted-foreground">{status}</span>
            <ThreadKindLabel thread={thread} />
            <time className="w-14 shrink-0 text-right text-[11px] text-muted-foreground" dateTime={thread.lastActivityAt}>{activityTime}</time>
          </div>
          {preview !== null && <p aria-live="polite" className="mt-1 line-clamp-3 break-words pl-4 text-[11px] text-muted-foreground">{preview}</p>}
        </> : <>
          <div className="flex min-w-0 items-center gap-2">
            <span aria-hidden="true" className={`size-2 shrink-0 rounded-full ${STATUS_DOT[status]}`} />
            <span className="min-w-0 flex-1 truncate text-sm font-medium">{title}</span>
            <time className="shrink-0 text-[11px] text-muted-foreground" dateTime={thread.lastActivityAt}>{activityTime}</time>
          </div>
          <div className="mt-1 flex min-w-0 items-center justify-between gap-2 pl-4 text-[11px]">
            <span className="flex shrink-0 items-center gap-1.5">
              <span className="font-medium text-muted-foreground">{status}</span>
              <ThreadKindLabel thread={thread} />
            </span>
            <span className="min-w-0 truncate text-muted-foreground">{projectName}</span>
          </div>
          {status === "Cannot open" && <p className="mt-1 truncate pl-4 text-[11px] text-danger">This thread cannot be opened</p>}
          {preview !== null && <p aria-live="polite" className="mt-1 line-clamp-3 break-words pl-4 text-[11px] text-muted-foreground">{preview}</p>}
        </>}
      </a>
    </li>
  );
}

/** The small kind label of a thread: Quick or Work. */
export function ThreadKindLabel({ thread }: { thread: Pick<LeadThread, "kind"> }) {
  const label = threadKindLabel(thread);
  return <span title={label === "Work" ? "Work thread: bound to one work item" : "Quick thread: no work item"}
    className="rounded border border-border px-1 text-[10px] leading-4 font-medium text-muted-foreground">{label}</span>;
}

/** The letter of a row in the collapsed sidebar: the first letter or digit of the title, else "#". */
export function railInitial(title: string): string {
  const match = /[\p{L}\p{N}]/u.exec(title);
  return match ? match[0].toUpperCase() : "#";
}
