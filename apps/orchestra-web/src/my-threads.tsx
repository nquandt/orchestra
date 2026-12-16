// My threads (`#/threads`): the person's threads across their projects. Its own chunk (React.lazy).
import { PageColumn, PageHeader } from "./layout.tsx";
import { pageWidth } from "./layout-model.ts";
import { Problem } from "./pending.tsx";
import { ThreadList, type ThreadListContext } from "./thread-list.tsx";

export function MyThreadsPage({ threads, projectsError }: { threads: ThreadListContext; projectsError: string | null }) {
  const width = pageWidth("threads");
  return (
    <div className="flex flex-col">
      <PageHeader width={width} title="My threads" />
      <PageColumn width={width} className="flex flex-col gap-4 pt-6 pb-12">
        <Problem message={projectsError} />
        <ThreadList threads={threads.data.orderedThreads} context={threads} label="My threads" empty="No threads yet. Start one with New thread (N)." />
      </PageColumn>
    </div>
  );
}
