// The start page (`#/`). A placeholder: the start page is designed but not built yet.
import { EmptyState } from "@orchestra/ui-session/components/app-state.tsx";
import { PageHeader } from "@orchestra/ui-session/components/settings-page.tsx";

export function StartPage() {
  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-6 p-4 sm:px-6">
      <PageHeader title="Start" />
      <EmptyState className="text-left">Start a new thread (N), open your Inbox, or pick a project on the left.</EmptyState>
    </div>
  );
}
