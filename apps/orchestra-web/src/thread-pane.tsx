// A thread as the second pane of My threads or of a project's Threads (docs/architecture.md, "Layout"): from 1920 px a
// click on a row opens the thread next to the list, in the same pane as the work item flyout (divider, width per
// person). The address names the thread, so a link opens the same pane; below 1920 px it opens the thread page.
import { useCallback, useEffect, useMemo } from "react";
import type { LeadThread } from "@orchestra/orchestra-contract";
import type { OrchestraApi } from "./api.ts";
import { SidePanel, useSidePanelMode } from "./layout.tsx";
import { LeadThreadPage, type ChatViewHandle } from "./lead.tsx";
import { go, paneFallbackRoute, paneThread, replaceRoute, routeHash, threadOpenRoute, withPaneThread, type Route, type ThreadRef } from "./route.ts";
import type { RegistryChat, RegistryCurrentChat } from "./shortcut-registry.ts";
import type { ThreadPaneControl } from "./thread-list.tsx";

/** What a list page needs for its pane: the thread in it (null: none), the row control, and Close. */
export interface ThreadPaneState {
  thread: ThreadRef | null;
  control: ThreadPaneControl | null;
  close: () => void;
}

export function useThreadPane(route: Route): ThreadPaneState {
  const pane = useSidePanelMode() === "pane";
  const current = paneThread(route);
  // A pane link below 1920 px: the thread page instead, with no new history entry.
  useEffect(() => {
    const fallback = paneFallbackRoute(route, pane);
    if (fallback) replaceRoute(fallback);
  }, [route, pane]);
  const open = useCallback((thread: LeadThread) => {
    const next = threadOpenRoute(route, { projectId: thread.projectId, threadId: thread.id }, pane);
    // Another thread while one is open replaces the entry, so Back does not step through each thread.
    if (current) replaceRoute(next);
    else go(next);
  }, [route, pane, current]);
  const close = useCallback(() => go(withPaneThread(route, null)), [route]);
  const control = useMemo(() => pane ? { selectedId: current?.threadId ?? null, open } : null, [pane, current?.threadId, open]);
  return { thread: pane ? current : null, control, close };
}

export function ThreadPane({ api, personId, state, onChatViewChange, onArchiveChat }: {
  api: OrchestraApi;
  personId: string;
  state: ThreadPaneState;
  onChatViewChange: (chat: RegistryCurrentChat | null, handle: ChatViewHandle | null) => void;
  /** Archive with Undo, staying on the list (the pane closes). */
  onArchiveChat: (chat: RegistryChat) => void;
}) {
  const { thread, close } = state;
  if (!thread) return null;
  return (
    <SidePanel label="Thread" personId={personId} fill>
      <LeadThreadPage key={`${thread.projectId}:${thread.threadId}`} api={api} projectId={thread.projectId} threadId={thread.threadId}
        pane={{ fullPageHref: routeHash({ page: "thread", ...thread }), onClose: close }}
        onChatViewChange={onChatViewChange} onArchiveChat={(chat) => { onArchiveChat(chat); close(); }} />
    </SidePanel>
  );
}
