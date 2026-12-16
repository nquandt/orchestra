import type { Density, LeadThread } from "@orchestra/orchestra-contract";
import { EmptyState } from "@orchestra/ui-session/components/app-state.tsx";
import { chatRowKey } from "./chat-view-model.ts";
import { OrchestraLeadThreadEntry, type OrchestraSidebarData } from "./session-list.tsx";

/**
 * What a list of thread rows needs from the shell: the thread data (one cache with the sidebar badge and the thread
 * page), the project names, the rows hidden while their archive waits for Undo, the Space preview and the row hooks
 * (focus for the j/k keys, prefetch on hover).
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

/** Thread rows. The list is a `data-chat-list` box: j/k move the focus between its rows, Space shows the last message. */
export function ThreadList({ threads, context, label, empty, density = context.density, pane = null }: { threads: readonly LeadThread[]; context: ThreadListContext; label: string; empty: string; density?: Density; pane?: ThreadPaneControl | null }) {
  const visible = threads.filter((thread) => !context.hiddenKeys.has(chatRowKey(thread)));
  if (context.data.loadError && visible.length === 0) return <p role="status" className="text-xs text-danger">{context.data.loadError}</p>;
  if (visible.length === 0) return <EmptyState className="text-left text-sm">{context.data.loaded ? empty : "Loading threads…"}</EmptyState>;
  return (
    <ul data-chat-list aria-label={label} className="divide-y divide-border">
      {visible.map((thread) => <OrchestraLeadThreadEntry key={chatRowKey(thread)} thread={thread}
        projectName={context.projectNames.get(thread.projectId) ?? thread.projectId}
        active={pane?.selectedId === thread.id} density={density} onOpen={pane?.open}
        unavailableSessionIds={context.data.unavailableSessionIds} sessionStates={context.data.sessionStates}
        firstMessage={context.data.titleSummaries.get(thread.id) ?? null}
        preview={context.preview?.key === chatRowKey(thread) ? context.preview.text : null}
        onRowFocus={context.onRowFocus} onRowBlur={context.onRowBlur} onPrefetch={context.onPrefetch} />)}
    </ul>
  );
}

/** The threads of one project: the person's own, then the threads that others share with the project. */
export function ProjectThreadList({ projectId, context, density = context.density, pane = null }: { projectId: string; context: ThreadListContext; density?: Density; pane?: ThreadPaneControl | null }) {
  const own = context.data.orderedThreads.filter((thread) => thread.projectId === projectId);
  const shared = context.data.sharedThreadsByProject.get(projectId) ?? [];
  return (
    <div className="flex flex-col gap-8">
      <section className="flex flex-col gap-2">
        <h2 className="type-section-title">Your threads</h2>
        <ThreadList threads={own} context={context} density={density} label="Your threads in this project" empty="No threads in this project yet." pane={pane} />
      </section>
      {shared.length > 0 && <section className="flex flex-col gap-2">
        <h2 className="type-section-title">Shared with the project</h2>
        <ThreadList threads={shared} context={context} density={density} label="Threads shared with this project" empty="No shared threads." pane={pane} />
      </section>}
    </div>
  );
}
