import { useEffect, useRef, useState, type RefObject } from "react";
import { allows, type LeadThread, type Me, type NeedsYouCard, type Project, type WorkItem } from "@orchestra/orchestra-contract";
import { ChevronDown, Command, FolderKanban, Inbox, LogOut, MessageSquare, Monitor, Moon, PanelLeftClose, PanelLeftOpen, Plus, Settings, Sun, X } from "lucide-react";

import { OrchestraMark } from "@orchestra/ui-session/components/brand.tsx";
import { setTheme, useTheme, type ThemeChoice } from "@orchestra/ui-session/lib/theme.ts";
import { RAIL_DOT, RAIL_MARK } from "./rail.ts";
import { OrchestraLeadThreadEntry, type OrchestraSidebarData } from "./session-list.tsx";
import { chatRowKey } from "./chat-view-model.ts";
import { needsYouCardKey, needsYouItemIsTerminal, needsYouItemKey } from "./needs-you-model.ts";
import type { OrchestraApi } from "./api.ts";
import type { Route } from "./route.ts";

const DISMISSED_NEEDS_YOU = "orchestra.needs-you.dismissed.";
const THEMES: readonly { value: ThemeChoice; label: string; Icon: typeof Monitor }[] = [
  { value: "system", label: "System", Icon: Monitor },
  { value: "light", label: "Light", Icon: Sun },
  { value: "dark", label: "Dark", Icon: Moon },
];

export function useNeedsYouCount(api: OrchestraApi, personId: string): number {
  const [count, setCount] = useState(0);
  useEffect(() => {
    let live = true;
    const load = async () => {
      try {
        const cards = await api.needsYou();
        const dismissed = readDismissed(personId);
        const projects = new Map<string, NeedsYouCard[]>();
        for (const card of cards) {
          const group = projects.get(card.projectId);
          if (group) group.push(card);
          else projects.set(card.projectId, [card]);
        }
        const states = new Map<string, WorkItem["state"]>();
        await Promise.all([...projects].map(async ([projectId, projectCards]) => {
          try {
            const items = await api.workItems(projectId);
            for (const card of projectCards) {
              const state = items.find((item) => item.id === card.itemId)?.state;
              if (state) states.set(needsYouItemKey(card), state);
            }
          } catch { /* The Needs-you page keeps an item visible when its state is unknown. */ }
        }));
        const visible = cards.filter((card) => !dismissed.has(needsYouCardKey(card))
          && !needsYouItemIsTerminal(states.get(needsYouItemKey(card))));
        if (live) setCount(visible.length);
      } catch {
        if (live) setCount(0);
      }
    };
    void load();
    const timer = window.setInterval(() => void load(), 30_000);
    window.addEventListener("focus", load);
    return () => {
      live = false;
      window.clearInterval(timer);
      window.removeEventListener("focus", load);
    };
  }, [api, personId]);
  return count;
}

function readDismissed(personId: string): Set<string> {
  try {
    const saved: unknown = JSON.parse(window.localStorage.getItem(`${DISMISSED_NEEDS_YOU}${personId}`) ?? "[]");
    return new Set(Array.isArray(saved) ? saved.filter((value): value is string => typeof value === "string") : []);
  } catch { return new Set(); }
}

export function Sidebar({
  api,
  me,
  route,
  projects,
  chats,
  needsYouCount,
  collapsed,
  currentProjectId,
  firstProjectRef,
  closeButtonRef,
  onToggleCollapsed,
  onNewChat,
  onOpenSettings,
  onOpenShortcuts,
  onSignOut,
  onCloseMobile,
  hiddenChatKeys,
  chatPreview,
  onChatRowFocus,
  onChatRowBlur,
}: {
  api: OrchestraApi;
  me: Me;
  route: Route;
  projects: Project[] | null;
  chats: OrchestraSidebarData;
  needsYouCount: number;
  collapsed: boolean;
  currentProjectId?: string;
  firstProjectRef: RefObject<HTMLAnchorElement | null>;
  closeButtonRef: RefObject<HTMLButtonElement | null>;
  onToggleCollapsed: () => void;
  onNewChat: (projectId?: string) => void;
  onOpenSettings: () => void;
  onOpenShortcuts: () => void;
  onSignOut: () => void;
  onCloseMobile: () => void;
  /** Chats whose archive waits for its undo time: the list hides them. */
  hiddenChatKeys: ReadonlySet<string>;
  /** The last message of one chat row, shown after Space. */
  chatPreview: { key: string; text: string } | null;
  onChatRowFocus: (thread: LeadThread, title: string) => void;
  onChatRowBlur: (thread: LeadThread, next: EventTarget | null) => void;
}) {
  const accountName = me.login ?? "Account";
  const activeProjects = projects?.filter((project) => project.state === "active")
    .sort((a, b) => Number(a.kind !== "workspace") - Number(b.kind !== "workspace")) ?? [];
  const writableProjects = activeProjects.filter((project) => allows(project.role, "write"));
  const currentProject = currentProjectId ? activeProjects.find((project) => project.id === currentProjectId) : undefined;
  const chatProjectNames = new Map(activeProjects.map((project) => [project.id, project.kind === "workspace" ? "Workspace" : project.name]));
  const ownThreads = chats.orderedThreads.filter((thread) => !hiddenChatKeys.has(chatRowKey(thread)));
  const rowProps = (thread: LeadThread) => ({
    preview: chatPreview?.key === chatRowKey(thread) ? chatPreview.text : null,
    onRowFocus: onChatRowFocus,
    onRowBlur: onChatRowBlur,
  });

  return (
    // w-full: the panel fills the sidebar column exactly (no strip between the panel and the border of the column).
    <div className="flex h-full min-h-0 w-full min-w-0 flex-col bg-background">
      <header className={`flex h-12 shrink-0 items-center border-b border-border ${collapsed ? "justify-center" : "gap-2 px-3"}`}>
        {/* The rail has no room for the logo and the expand button side by side: it shows only the expand button. */}
        {!collapsed && <a href="#/" aria-label="Orchestra home" onClick={onCloseMobile} className="flex min-w-0 items-center gap-2 rounded-md p-1 text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
          <OrchestraMark className="size-6 shrink-0" />
          <span className="truncate text-sm font-semibold">Orchestra</span>
        </a>}
        <button type="button" title={collapsed ? "Expand sidebar ([)" : "Collapse sidebar ([)"} aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"} onClick={onToggleCollapsed}
          className={`hidden items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring md:inline-flex ${collapsed ? "size-10" : "ml-auto size-8"}`}>
          {collapsed ? <PanelLeftOpen className="size-4" /> : <PanelLeftClose className="size-4" />}
        </button>
        <button ref={closeButtonRef} type="button" aria-label="Close sidebar" onClick={onCloseMobile} className="ml-auto rounded-md p-1.5 text-muted-foreground hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring md:hidden"><X className="size-4" /></button>
      </header>

      <div data-chat-list className={`scrollbar-thin min-h-0 flex-1 overflow-y-auto p-2 ${collapsed ? "space-y-2" : "space-y-4"}`}>
        <div className="space-y-1">
          <button type="button" disabled={writableProjects.length === 0} onClick={() => { onNewChat(writableProjects.length === 1 ? writableProjects[0]!.id : undefined); onCloseMobile(); }} title="New chat (n)"
            className={`group/new flex items-center rounded-md text-left text-sm font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${collapsed ? RAIL_ROW : "min-h-10 w-full gap-3 bg-primary px-3 text-primary-foreground hover:opacity-90"}`}>
            {/* On the rail the mark is a 32 px square like every other rail row; the 40 px row is the hit area. */}
            {collapsed
              ? <span aria-hidden="true" className={RAIL_MARK + " bg-primary text-primary-foreground group-hover/new:opacity-90"}><Plus className="size-4" /></span>
              : <Plus className="size-4 shrink-0" />}<span className={collapsed ? "sr-only" : "flex-1"}>New chat</span>
            {!collapsed && <kbd className="rounded border border-primary-foreground/30 px-1.5 py-0.5 text-[10px]">N</kbd>}
          </button>
          <a href="#/" aria-current={route.page === "home" ? "page" : undefined} onClick={onCloseMobile} title={`Needs you (${needsYouCount})`}
            className={`relative flex items-center rounded-md text-sm hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${route.page === "home" ? "bg-accent font-medium" : ""} ${collapsed ? RAIL_ROW : "min-h-10 gap-3 px-3"}`}>
            {collapsed
              ? <span aria-hidden="true" className={RAIL_MARK + " relative"}><Inbox className="size-4" />{needsYouCount > 0 && <span className={RAIL_DOT + " bg-warn"} />}</span>
              : <Inbox className="size-4 shrink-0" />}
            <span className={collapsed ? "sr-only" : "flex-1"}>Needs you</span>
            {/* No badge at 0. On the rail the badge is a corner dot, so it never covers the icon. */}
            {needsYouCount > 0 && (collapsed
              ? <span className="sr-only">{needsYouCount} items need you</span>
              : <span aria-label={`${needsYouCount} items need you`} className="rounded-full bg-warn-bg px-2 py-0.5 text-[11px] font-medium text-warn">{needsYouCount}</span>)}
          </a>
        </div>

        <section aria-labelledby="sidebar-chats-title">
          {collapsed
            ? <RailDivider id="sidebar-chats-title" label="Chats" />
            : <a id="sidebar-chats-title" href="#/" onClick={onCloseMobile} className="mb-1 flex min-h-8 items-center gap-2 rounded-md px-2 text-xs font-semibold tracking-wide text-muted-foreground uppercase hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
              <MessageSquare className="size-4 shrink-0" /><span>Chats</span>
            </a>}
          {chats.loadError && <p role="status" className={`px-2 py-2 text-xs text-danger ${collapsed ? "sr-only" : ""}`}>{chats.loadError}</p>}
          {!projects && <p className={`px-2 py-2 text-xs text-muted-foreground ${collapsed ? "sr-only" : ""}`}>Loading projects…</p>}
          {projects && ownThreads.length === 0 && chats.sharedThreadsByProject.size === 0 && !chats.loadError && <p className={`px-2 py-2 text-xs text-muted-foreground ${collapsed ? "sr-only" : ""}`}>{chats.loaded ? "No chats yet." : "Loading chats…"}</p>}
          <ul className="space-y-0.5">
            {ownThreads.map((thread) => <OrchestraLeadThreadEntry {...rowProps(thread)} key={`${thread.projectId}:${thread.id}`} thread={thread}
              projectName={chatProjectNames.get(thread.projectId) ?? thread.projectId}
              active={route.page === "lead-thread" && route.projectId === thread.projectId && route.threadId === thread.id}
              unavailableSessionIds={chats.unavailableSessionIds} sessionStates={chats.sessionStates}
              firstMessage={chats.titleSummaries.get(thread.id) ?? null}
              collapsed={collapsed}
              onNavigate={onCloseMobile} />)}
          </ul>
        </section>
        {activeProjects.flatMap((project) => {
          const threads = chats.sharedThreadsByProject.get(project.id) ?? [];
          if (threads.length === 0) return [];
          const label = chatProjectNames.get(project.id) ?? project.id;
          const headingId = `sidebar-shared-${project.id}`;
          return [
            <section key={project.id} aria-labelledby={headingId}>
              {collapsed
                ? <RailDivider id={headingId} label={`Shared in ${label}`} />
                : <div id={headingId} className="mb-1 flex min-h-8 items-center gap-2 rounded-md px-2 text-xs font-semibold tracking-wide text-muted-foreground uppercase">
                  <MessageSquare className="size-4 shrink-0" /><span>Shared in {label}</span>
                </div>}
              <ul className="space-y-0.5">
                {threads.map((thread) => <OrchestraLeadThreadEntry {...rowProps(thread)} key={`${thread.projectId}:${thread.id}`} thread={thread}
                  projectName={label}
                  active={route.page === "lead-thread" && route.projectId === thread.projectId && route.threadId === thread.id}
                  unavailableSessionIds={chats.unavailableSessionIds} sessionStates={chats.sessionStates}
                  firstMessage={chats.titleSummaries.get(thread.id) ?? null}
                  collapsed={collapsed}
                  onNavigate={onCloseMobile} />)}
              </ul>
            </section>,
          ];
        })}

        <section aria-labelledby="sidebar-projects-title">
          {collapsed
            ? <RailDivider id="sidebar-projects-title" label="Projects" />
            : <div id="sidebar-projects-title" className="mb-1 flex min-h-8 items-center gap-2 rounded-md px-2 text-xs font-semibold tracking-wide text-muted-foreground uppercase">
              <FolderKanban className="size-4 shrink-0" /><span>Projects</span>
            </div>}
          {!projects && <p className={`px-2 py-2 text-xs text-muted-foreground ${collapsed ? "sr-only" : ""}`}>Loading projects…</p>}
          {projects && activeProjects.length === 0 && <p className={`px-2 py-2 text-xs text-muted-foreground ${collapsed ? "sr-only" : ""}`}>No active projects.</p>}
          <ul className="space-y-0.5">
            {activeProjects.map((project, index) => {
              const label = project.kind === "workspace" ? "Workspace" : project.name;

              const isCurrent = (route.page === "project" && route.id === project.id && route.tab !== "settings")
                || ((route.page === "item" || route.page === "session" || route.page === "lead-thread") && route.projectId === project.id);
              return <li key={project.id} className={`group relative flex min-w-0 items-center rounded-md ${collapsed ? "" : "hover:bg-accent"}`}>
                <a ref={index === 0 ? firstProjectRef : undefined} href={`#/projects/${encodeURIComponent(project.id)}/work`} onClick={onCloseMobile} title={label} aria-current={isCurrent ? "page" : undefined}

                  className={`flex items-center rounded-md text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${isCurrent ? "bg-accent font-medium" : ""} ${collapsed ? `${RAIL_ROW} hover:bg-accent` : "min-h-9 min-w-0 flex-1 gap-2 px-2 pr-9"}`}>
                  <span className={`flex shrink-0 items-center justify-center font-semibold ${collapsed ? `${RAIL_MARK} text-xs` : "size-5 rounded text-[10px]"} ${isCurrent && collapsed ? "bg-background text-foreground" : "bg-muted text-muted-foreground"}`}>{label.trim().slice(0, 1).toUpperCase() || "P"}</span>
                  <span className={collapsed ? "sr-only" : "min-w-0 flex-1 truncate"}>{label}</span>

                  {!collapsed && <span className="shrink-0 text-[10px] text-muted-foreground">{chats.runningSessionCounts.get(project.id) ?? 0} running</span>}
                </a>
                <a href={`#/projects/${encodeURIComponent(project.id)}/settings`} aria-label={`${label} settings`} title={`${label} settings`} onClick={onCloseMobile}
                  className={`absolute right-1 rounded p-1.5 text-muted-foreground hover:bg-background hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring md:opacity-0 md:group-hover:opacity-100 md:group-focus-within:opacity-100 ${collapsed ? "hidden" : ""}`}>
                  <Settings className="size-3.5" />
                </a>
              </li>;
            })}
          </ul>
          {currentProject && <span className="sr-only">Current project: {currentProject.kind === "workspace" ? "Workspace" : currentProject.name}</span>}
        </section>
      </div>

      <AccountMenu accountName={accountName} collapsed={collapsed} onSettings={() => { onOpenSettings(); onCloseMobile(); }} onShortcuts={() => { onOpenShortcuts(); onCloseMobile(); }} onSignOut={onSignOut} />
    </div>
  );
}

/** One row of the collapsed sidebar (the rail): a 40 px square, centered in the column, the icon in its middle. */
const RAIL_ROW = "relative mx-auto size-10 justify-center px-0";

/** A section heading on the rail: a short line; the name stays for screen readers. */
function RailDivider({ id, label }: { id: string; label: string }) {
  return <div id={id} className="flex h-3 items-center justify-center"><span className="sr-only">{label}</span><span aria-hidden="true" className="h-px w-6 bg-border" /></div>;
}

function AccountMenu({ accountName, collapsed, onSettings, onShortcuts, onSignOut }: {
  accountName: string;
  collapsed: boolean;
  onSettings: () => void;
  onShortcuts: () => void;
  onSignOut: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [showThemes, setShowThemes] = useState(false);
  const wrapper = useRef<HTMLDivElement>(null);
  const { choice } = useTheme();
  const initials = accountName.trim().split(/[\s@._-]+/).filter(Boolean).slice(0, 2).map((part) => part[0]!.toUpperCase()).join("") || "?";

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!wrapper.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  return (
    <div ref={wrapper} className="relative shrink-0 border-t border-border p-2">
      {open && <div role="menu" aria-label="Account menu" className="absolute bottom-full left-2 z-50 mb-2 w-60 rounded-lg border border-border bg-card p-1.5 shadow-xl">
        <button type="button" role="menuitem" onClick={() => { setOpen(false); onSettings(); }} className="flex min-h-10 w-full items-center gap-3 rounded-md px-2.5 text-left text-sm hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
          <Settings className="size-4 text-muted-foreground" />Settings
        </button>
        <button type="button" role="menuitem" onClick={() => { setOpen(false); onShortcuts(); }} className="flex min-h-10 w-full items-center gap-3 rounded-md px-2.5 text-left text-sm hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
          <Command className="size-4 text-muted-foreground" />Keyboard shortcuts<kbd className="ml-auto text-xs text-muted-foreground">?</kbd>
        </button>
        <button type="button" role="menuitem" aria-haspopup="true" aria-expanded={showThemes} onClick={() => setShowThemes((value) => !value)} className="flex min-h-10 w-full items-center gap-3 rounded-md px-2.5 text-left text-sm hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
          <Sun className="size-4 text-muted-foreground" />Theme<span className="ml-auto text-xs text-muted-foreground">{THEMES.find((theme) => theme.value === choice)?.label}<ChevronDown className="ml-1 inline size-3" /></span>
        </button>
        {showThemes && <div role="radiogroup" aria-label="Theme" className="mb-1 ml-7 border-l border-border pl-2">
          {THEMES.map(({ value, label, Icon }) => <button key={value} type="button" role="radio" aria-checked={choice === value} onClick={() => setTheme(value)} className="flex min-h-9 w-full items-center gap-2 rounded-md px-2 text-left text-xs hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
            <Icon className="size-3.5 text-muted-foreground" />{label}{choice === value && <span className="ml-auto text-muted-foreground">Current</span>}
          </button>)}
        </div>}
        <div className="my-1 border-t border-border" />
        <button type="button" role="menuitem" onClick={() => { setOpen(false); onSignOut(); }} className="flex min-h-10 w-full items-center gap-3 rounded-md px-2.5 text-left text-sm hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
          <LogOut className="size-4 text-muted-foreground" />Sign out
        </button>
      </div>}
      <button type="button" aria-haspopup="menu" aria-expanded={open} aria-label={`Account menu for ${accountName}`} title={accountName} onClick={() => { setOpen((value) => !value); setShowThemes(false); }}
        className={`flex items-center rounded-md hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${collapsed ? RAIL_ROW : "min-h-10 w-full gap-3 px-2"}`}>
        <span aria-hidden="true" className="flex size-7 shrink-0 items-center justify-center rounded-full bg-accent text-[11px] font-semibold">{initials}</span>
        {!collapsed && <><span className="min-w-0 flex-1 truncate text-left text-sm font-medium">{accountName}</span><ChevronDown className="size-4 text-muted-foreground" /></>}
      </button>
    </div>
  );
}
