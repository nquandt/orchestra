// My threads (`#/threads`): the person's threads across their projects. Its own chunk (React.lazy).
import { PageHeader } from "@orchestra/ui-session/components/settings-page.tsx";
import { Problem } from "./pending.tsx";
import { ThreadList, type ThreadListContext } from "./thread-list.tsx";

export function MyThreadsPage({ threads, projectsError }: { threads: ThreadListContext; projectsError: string | null }) {
  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-4 p-4 sm:px-6">
      <PageHeader title="My threads" />
      <Problem message={projectsError} />
      <ThreadList threads={threads.data.orderedThreads} context={threads} label="My threads" empty="No threads yet. Start one with New thread (N)." />
    </div>
  );
}
