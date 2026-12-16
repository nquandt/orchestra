// My threads (`#/threads`): the person's threads across their projects. Its own chunk (React.lazy). From 1920 px a
// thread opens as the second pane next to the list (`#/threads?project={id}&thread={thread}`).
import type { OrchestraApi } from "./api.ts";
import { Meta } from "@orchestra/ui-session/components/ui/meta.tsx";
import { PageColumn, PageHeader } from "./layout.tsx";
import { pageWidth } from "./layout-model.ts";
import type { ChatViewHandle } from "./lead.tsx";
import { Problem } from "./pending.tsx";
import type { Route } from "./route.ts";
import type { RegistryChat, RegistryCurrentChat } from "./shortcut-registry.ts";
import { chatRowKey } from "./chat-view-model.ts";
import { ThreadList, type ThreadListContext } from "./thread-list.tsx";
import { ThreadPane, useThreadPane } from "./thread-pane.tsx";

export function MyThreadsPage({ api, route, personId, threads, projectsError, onChatViewChange, onArchiveChat }: {
  api: OrchestraApi;
  route: Route;
  personId: string;
  threads: ThreadListContext;
  projectsError: string | null;
  onChatViewChange: (chat: RegistryCurrentChat | null, handle: ChatViewHandle | null) => void;
  onArchiveChat: (chat: RegistryChat) => void;
}) {
  const visibleThreads = threads.data.orderedThreads.filter((thread) => !threads.hiddenKeys.has(chatRowKey(thread)));
  const width = pageWidth("threads");
  const pane = useThreadPane(route);
  const projectCount = new Set(visibleThreads.map((thread) => thread.projectId)).size;
  const headerMeta = <Meta parts={threads.data.loaded ? [`${visibleThreads.length} ${visibleThreads.length === 1 ? "thread" : "threads"}`, `${projectCount} ${projectCount === 1 ? "project" : "projects"}`] : []} />;
  return (
    <div className="flex flex-col">
      <PageHeader width={width} title="My threads" meta={headerMeta} />
      <PageColumn width={width} className="flex flex-col gap-4 pt-6 pb-12">
        <Problem message={projectsError} />
        <ThreadList threads={threads.data.orderedThreads} context={threads} label="My threads" empty="No threads yet. Start one with New thread (N)." pane={pane.control} showFilters />
      </PageColumn>
      <ThreadPane api={api} personId={personId} state={pane} onChatViewChange={onChatViewChange} onArchiveChat={onArchiveChat} />
    </div>
  );
}
