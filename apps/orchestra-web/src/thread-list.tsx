import type { LeadThread } from "@orchestra/orchestra-contract";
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
}

/** Thread rows. The list is a `data-chat-list` box: j/k move the focus between its rows, Space shows the last message. */
export function ThreadList({ threads, context, label, empty }: { threads: readonly LeadThread[]; context: ThreadListContext; label: string; empty: string }) {
  const visible = threads.filter((thread) => !context.hiddenKeys.has(chatRowKey(thread)));
  if (context.data.loadError && visible.length === 0) return <p role="status" className="text-xs text-danger">{context.data.loadError}</p>;
  if (visible.length === 0) return <EmptyState className="text-left text-sm">{context.data.loaded ? empty : "Loading threads…"}</EmptyState>;
  return (
    <ul data-chat-list aria-label={label} className="space-y-0.5">
      {visible.map((thread) => <OrchestraLeadThreadEntry key={chatRowKey(thread)} thread={thread}
        projectName={context.projectNames.get(thread.projectId) ?? thread.projectId}
        active={false}
        unavailableSessionIds={context.data.unavailableSessionIds} sessionStates={context.data.sessionStates}
        firstMessage={context.data.titleSummaries.get(thread.id) ?? null}
        preview={context.preview?.key === chatRowKey(thread) ? context.preview.text : null}
        onRowFocus={context.onRowFocus} onRowBlur={context.onRowBlur} onPrefetch={context.onPrefetch} />)}
    </ul>
  );
}

/** The threads of one project: the person's own, then the threads that others share with the project. */
export function ProjectThreadList({ projectId, context }: { projectId: string; context: ThreadListContext }) {
  const own = context.data.orderedThreads.filter((thread) => thread.projectId === projectId);
  const shared = context.data.sharedThreadsByProject.get(projectId) ?? [];
  return (
    <div className="flex flex-col gap-4">
      <section className="flex flex-col gap-1">
        <h2 className="text-sm font-semibold">Your threads</h2>
        <ThreadList threads={own} context={context} label="Your threads in this project" empty="No threads in this project yet." />
      </section>
      {shared.length > 0 && <section className="flex flex-col gap-1">
        <h2 className="text-sm font-semibold">Shared with the project</h2>
        <ThreadList threads={shared} context={context} label="Threads shared with this project" empty="No shared threads." />
      </section>}
    </div>
  );
}
