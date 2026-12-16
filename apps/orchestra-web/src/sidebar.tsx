import { useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { useQuery } from "@tanstack/react-query";
import type { Me, Project } from "@orchestra/orchestra-contract";
import { ChevronDown, ChevronRight, Command, Inbox, LogOut, MessagesSquare, Monitor, Moon, PanelLeftClose, PanelLeftOpen, Plus, Search, Settings, Sun, X } from "lucide-react";

import { Avatar } from "@orchestra/ui-session/components/ui/avatar.tsx";
import { KeyCap } from "@orchestra/ui-session/components/ui/key-cap.tsx";
import { Meta } from "@orchestra/ui-session/components/ui/meta.tsx";
import { setTheme, useTheme, type ThemeChoice } from "@orchestra/ui-session/lib/theme.ts";
import { RAIL_DOT, RAIL_MARK } from "./rail.ts";
import { countNeedsYouCards, failedRunUpdates } from "./needs-you-model.ts";
import { usePreferences } from "./use-preferences.ts";
import { useInboxMarks } from "./inbox-marks.ts";
import { projectTabForRoute, routeInProject } from "./navigation.ts";
import { AUTOMATIONS_PROPOSAL_TAB, projectTabsFor } from "./project-tabs.tsx";
import type { OrchestraApi } from "./api.ts";
import { needsYouQuery, updatesQuery, useNeedsYouItemStates } from "./queries.ts";
import { routeHash, type Route } from "./route.ts";

const THEMES: readonly { value: ThemeChoice; label: string; Icon: typeof Monitor }[] = [
  { value: "system", label: "System", Icon: Monitor },
  { value: "light", label: "Light", Icon: Sun },
  { value: "dark", label: "Dark", Icon: Moon },
];

/**
 * The count of the Inbox badge: the cards that are not dismissed or snoozed, whose item is not done and whose kind the
 * person's `inboxNotify` has; with `failed-runs` also the failed runs and children (the same caches as the page).
 */
export function useNeedsYouCount(api: OrchestraApi, personId: string): number {
  const cards = useQuery(needsYouQuery(api)).data;
  const states = useNeedsYouItemStates(api, cards);
  const notify = usePreferences(api).preferences.inboxNotify;
  const updates = useQuery({ ...updatesQuery(api), enabled: notify.includes("failed-runs") }).data;
  // The Inbox's Done and Snooze marks (the same store as the page): the count changes at once.
  const { hidden } = useInboxMarks(personId);
  const failed = failedRunUpdates(updates, notify, hidden).length;
  if (!cards) return failed;
  return countNeedsYouCards(cards, states, hidden, notify) + failed;
}

/**
 * The fixed v2 sidebar: New thread, Inbox, My threads, then projects and their pages. Work is hidden for a project that
 * tracks work in threads only; Automations is shown as a non-interactive proposal until that page is approved.
 */
export function Sidebar({
  me,
  route,
  projects,
  runningSessionCounts,
  needsYouCount,
  collapsed,
  currentProjectId,
  firstProjectRef,
  closeButtonRef,
  onToggleCollapsed,
  onNewThread,
  onNewProject,
  onOpenCommandMenu,
  canCreateThread,
  onOpenSettings,
  onOpenShortcuts,
  onSignOut,
  onCloseMobile,
  onPrefetchProject,
}: {
  me: Me;
  route: Route;
  projects: Project[] | null;
  runningSessionCounts: ReadonlyMap<string, number>;
  needsYouCount: number;
  collapsed: boolean;
  currentProjectId?: string;
  firstProjectRef: RefObject<HTMLAnchorElement | null>;
  closeButtonRef: RefObject<HTMLButtonElement | null>;
  onToggleCollapsed: () => void;
  onNewThread: () => void;
  /** Open the projects page with its "New project" field in focus. */
  onNewProject: () => void;
  onOpenCommandMenu: () => void;
  /** The person may write to an active project. */
  canCreateThread: boolean;
  onOpenSettings: () => void;
  onOpenShortcuts: () => void;
  onSignOut: () => void;
  onCloseMobile: () => void;
  /** Hover or focus of a project row: its board loads before the click. */
  onPrefetchProject: (projectId: string) => void;
}) {
  const accountName = me.login ?? "Account";
  const activeProjects = projects?.filter((project) => project.state === "active")
    .sort((a, b) => Number(a.kind !== "workspace") - Number(b.kind !== "workspace")) ?? [];
  const currentProject = currentProjectId ? activeProjects.find((project) => project.id === currentProjectId) : undefined;
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set(currentProjectId ? [currentProjectId] : []));
  useEffect(() => {
    if (currentProjectId) setExpanded((current) => current.has(currentProjectId) ? current : new Set([...current, currentProjectId]));
  }, [currentProjectId]);
  const toggleProject = (projectId: string) => setExpanded((current) => {
    const next = new Set(current);
    if (!next.delete(projectId)) next.add(projectId);
    return next;
  });
  const currentTab = projectTabForRoute(route);

  const needsYouLabel = `${needsYouCount} item${needsYouCount === 1 ? "" : "s"} need${needsYouCount === 1 ? "s" : ""} you`;
  return (
    <div className="flex h-full min-h-0 w-full min-w-0 flex-col bg-canvas">
      <header className={`mt-2 flex h-10 shrink-0 items-center ${collapsed ? "justify-center" : "gap-2 px-3"}`}>
        {!collapsed && <a href="#/" aria-label="Orchestra start page" onClick={onCloseMobile} className="flex min-w-0 flex-1 items-center gap-2 rounded-md p-1 text-foreground">
          <span aria-hidden="true" className="flex size-[22px] shrink-0 items-center justify-center rounded-md bg-foreground text-xs leading-none font-medium text-canvas">O</span>
          <span className="truncate text-[13px] font-medium">Orchestra</span>
        </a>}
        {!collapsed && <button type="button" title="Search" aria-label="Search" onClick={() => { onOpenCommandMenu(); onCloseMobile(); }}
          className="inline-flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground"><Search className="size-4" /></button>}
        <button type="button" title={collapsed ? "Expand sidebar ([)" : "Collapse sidebar ([)"} aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"} onClick={onToggleCollapsed}
          className={`hidden items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground md:inline-flex ${collapsed ? "size-10" : "size-7"}`}>
          {collapsed ? <PanelLeftOpen className="size-4" /> : <PanelLeftClose className="size-4" />}
        </button>
        <button ref={closeButtonRef} type="button" aria-label="Close sidebar" onClick={onCloseMobile} className="ml-auto rounded-md p-1.5 text-muted-foreground hover:bg-accent md:hidden"><X className="size-4" /></button>
      </header>
      <nav aria-label="Main" className={`scrollbar-thin gutter-stable min-h-0 flex-1 overflow-y-auto px-2 pt-1.5 pb-2 ${collapsed ? "space-y-2" : "space-y-4"}`}>
        <div className="space-y-1">
          <button type="button" disabled={!canCreateThread} onClick={() => { onNewThread(); onCloseMobile(); }} title="New thread (N)"
            className={`group/new flex items-center rounded-md text-left text-[13px] leading-5 font-medium disabled:opacity-50 ${collapsed ? RAIL_ROW : "h-8 w-full gap-2.5 border border-input bg-field px-2.5 text-foreground hover:bg-field-hover"}`}>
            {collapsed
              ? <span aria-hidden="true" className={RAIL_MARK + " bg-primary text-primary-foreground group-hover/new:opacity-90"}><Plus className="size-4" /></span>
              : <Plus className="size-4 shrink-0" />}<span className={collapsed ? "sr-only" : "flex-1"}>New thread</span>
            {!collapsed && <KeyCap>N</KeyCap>}
          </button>
          <NavRow href={routeHash({ page: "inbox" })} label="Inbox" icon={<Inbox className="size-4" />} current={route.page === "inbox"} collapsed={collapsed} onNavigate={onCloseMobile}
            title={`Inbox (${needsYouCount})`} dot={needsYouCount > 0}
            badge={needsYouCount > 0 && (collapsed
              ? <span className="sr-only">{needsYouLabel}</span>
              : <span aria-label={needsYouLabel} className="inline-flex h-[18px] min-w-5 items-center justify-center rounded-[9px] bg-warn-bg px-1.5 text-xs leading-[18px] font-medium text-warn">{needsYouCount}</span>)} />
          <NavRow href={routeHash({ page: "threads" })} label="My threads" icon={<MessagesSquare className="size-4" />} current={route.page === "threads"} collapsed={collapsed} onNavigate={onCloseMobile} />
        </div>

        <section aria-labelledby="sidebar-projects-title">
          {collapsed
            ? <RailDivider id="sidebar-projects-title" label="Projects" />
            : <div className="mb-1 flex min-h-8 items-center gap-1 pl-2.5">
              <a id="sidebar-projects-title" href={routeHash({ page: "projects" })} onClick={onCloseMobile} title="All projects"
                className="flex-1 rounded-md text-xs leading-4 font-medium text-faint hover:text-foreground">Projects</a>
              <button type="button" title="New project" aria-label="New project" onClick={() => { onNewProject(); onCloseMobile(); }}
                className="inline-flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground"><Plus className="size-4" /></button>
            </div>}
          {!projects && <p className={`px-2 py-2 text-xs text-muted-foreground ${collapsed ? "sr-only" : ""}`}>Loading projects…</p>}
          {projects && activeProjects.length === 0 && <p className={`px-2 py-2 text-xs text-muted-foreground ${collapsed ? "sr-only" : ""}`}>No active projects.</p>}
          <ul className="space-y-0.5">
            {activeProjects.map((project, index) => {
              const label = project.kind === "workspace" ? "Workspace" : project.name;
              const inProject = routeInProject(route, project.id);
              const open = !collapsed && expanded.has(project.id);
              const running = runningSessionCounts.get(project.id) ?? 0;
              const pagesId = `sidebar-project-pages-${project.id}`;
              return <li key={project.id} className="min-w-0">
                <div className={`group relative flex min-w-0 items-center rounded-md ${collapsed ? "" : "hover:bg-accent"}`}>
                  <a ref={index === 0 ? firstProjectRef : undefined} href={routeHash({ page: "project", id: project.id })} onClick={onCloseMobile} title={label}
                    aria-current={inProject && collapsed ? "page" : undefined}
                    onPointerEnter={() => onPrefetchProject(project.id)} onFocus={() => onPrefetchProject(project.id)}
                    className={`flex items-center rounded-md text-[13px] ${inProject ? "font-medium" : ""} ${inProject && collapsed ? "bg-accent" : ""} ${collapsed ? `${RAIL_ROW} hover:bg-accent` : "h-8 min-w-0 flex-1 gap-2.5 px-2.5 pr-8"}`}>
                    <span className={`flex shrink-0 items-center justify-center rounded-[5px] border border-border font-medium ${collapsed ? `${RAIL_MARK} text-xs` : "size-[18px] text-[10px]"} ${inProject && collapsed ? "bg-background text-foreground" : "bg-muted text-muted-foreground"}`}>{label.trim().slice(0, 1).toUpperCase() || "P"}</span>
                    <span className={collapsed ? "sr-only" : "min-w-0 flex-1 truncate"}>{label}</span>
                    {!collapsed && running > 0 && <Meta parts={[`${running} running`]} className="shrink-0" />}
                  </a>
                  {!collapsed && <button type="button" aria-expanded={open} aria-controls={pagesId} aria-label={open ? `Close ${label}` : `Open ${label}`} onClick={() => toggleProject(project.id)}
                    className="absolute right-1 inline-flex size-6 items-center justify-center rounded-md text-muted-foreground hover:bg-background hover:text-foreground">
                    {open ? <ChevronDown className="size-3.5" /> : <ChevronRight className="size-3.5" />}
                  </button>}
                </div>
                {open && <ul id={pagesId} aria-label={`${label} pages`} className="mt-0.5 space-y-0.5">
                  {projectTabsFor(project).map((tab) => {
                    const current = inProject && currentTab === tab.id;
                    return <li key={tab.id}>
                      <a href={routeHash({ page: "project", id: project.id, tab: tab.id })} onClick={onCloseMobile} aria-current={current ? "page" : undefined}
                        onPointerEnter={tab.id === "work" ? () => onPrefetchProject(project.id) : undefined}
                        className={`flex h-[30px] items-center rounded-md pr-1 pl-[38px] text-[13px] hover:bg-accent ${current ? "bg-accent font-medium text-foreground" : "text-muted-foreground"}`}>
                        {tab.label}
                      </a>
                    </li>;
                  })}
                  <li aria-label={`${AUTOMATIONS_PROPOSAL_TAB.label}, proposal`}>
                    <span className="flex h-[30px] items-center rounded-md pr-1 pl-[38px] text-[13px] text-muted-foreground">
                      {AUTOMATIONS_PROPOSAL_TAB.label}<span className="ml-auto text-xs leading-4 text-faint">proposal</span>
                    </span>
                  </li>
                </ul>}
              </li>;
            })}
          </ul>
          {currentProject && <span className="sr-only">Current project: {currentProject.kind === "workspace" ? "Workspace" : currentProject.name}</span>}
        </section>
      </nav>

      <AccountMenu accountName={accountName} collapsed={collapsed} onSettings={() => { onOpenSettings(); onCloseMobile(); }} onShortcuts={() => { onOpenShortcuts(); onCloseMobile(); }} onSignOut={onSignOut} />
    </div>
  );
}

/** One top row of the sidebar (Inbox, My threads): an icon, a label and an optional badge; on the rail only the icon. */
function NavRow({ href, label, icon, current, collapsed, onNavigate, title, dot = false, badge }: {
  href: string;
  label: string;
  icon: ReactNode;
  current: boolean;
  collapsed: boolean;
  onNavigate: () => void;
  title?: string;
  /** On the rail, a corner dot on the icon (the badge does not fit). */
  dot?: boolean;
  badge?: ReactNode;
}) {
  return (
    <a href={href} aria-current={current ? "page" : undefined} onClick={onNavigate} title={title ?? label}
      className={`relative flex h-8 items-center rounded-md gap-2.5 px-2.5 text-[13px] hover:bg-accent ${current ? "bg-accent font-medium text-foreground" : "text-muted-foreground"} ${collapsed ? RAIL_ROW : ""}`}>
      {collapsed
        ? <span aria-hidden="true" className={RAIL_MARK + " relative"}>{icon}{dot && <span className={RAIL_DOT + " bg-warn"} />}</span>
        : <span aria-hidden="true" className={`shrink-0 ${current ? "text-foreground" : "text-faint"}`}>{icon}</span>}
      <span className={collapsed ? "sr-only" : "flex-1"}>{label}</span>
      {badge}
    </a>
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
    <div ref={wrapper} className={`relative shrink-0 p-2 ${collapsed ? "" : "flex items-center gap-1"}`}>
      {open && <div role="menu" aria-label="Account menu" className="absolute bottom-full left-2 z-50 mb-2 w-60 rounded-lg border border-border bg-card p-1.5 shadow-xl">
        <button type="button" role="menuitem" onClick={() => { setOpen(false); onSettings(); }} className="flex min-h-10 w-full items-center gap-3 rounded-md px-2.5 text-left text-sm hover:bg-accent">
          <Settings className="size-4 text-muted-foreground" />Settings
        </button>
        <button type="button" role="menuitem" onClick={() => { setOpen(false); onShortcuts(); }} className="flex min-h-10 w-full items-center gap-3 rounded-md px-2.5 text-left text-sm hover:bg-accent">
          <Command className="size-4 text-muted-foreground" />Keyboard shortcuts<kbd className="ml-auto text-xs text-muted-foreground">?</kbd>
        </button>
        <button type="button" role="menuitem" aria-haspopup="true" aria-expanded={showThemes} onClick={() => setShowThemes((value) => !value)} className="flex min-h-10 w-full items-center gap-3 rounded-md px-2.5 text-left text-sm hover:bg-accent">
          <Sun className="size-4 text-muted-foreground" />Theme<span className="ml-auto text-xs text-muted-foreground">{THEMES.find((theme) => theme.value === choice)?.label}<ChevronDown className="ml-1 inline size-3" /></span>
        </button>
        {showThemes && <div role="radiogroup" aria-label="Theme" className="mb-1 ml-7 border-l border-border pl-2">
          {THEMES.map(({ value, label, Icon }) => <button key={value} type="button" role="radio" aria-checked={choice === value} onClick={() => setTheme(value)} className="flex min-h-9 w-full items-center gap-2 rounded-md px-2 text-left text-xs hover:bg-accent">
            <Icon className="size-3.5 text-muted-foreground" />{label}{choice === value && <span className="ml-auto text-muted-foreground">Current</span>}
          </button>)}
        </div>}
        <div className="my-1 border-t border-border" />
        <button type="button" role="menuitem" onClick={() => { setOpen(false); onSignOut(); }} className="flex min-h-10 w-full items-center gap-3 rounded-md px-2.5 text-left text-sm hover:bg-accent">
          <LogOut className="size-4 text-muted-foreground" />Sign out
        </button>
      </div>}
      <button type="button" aria-haspopup="menu" aria-expanded={open} aria-label={`Account menu for ${accountName}`} title={accountName} onClick={() => { setOpen((value) => !value); setShowThemes(false); }}
        className={`flex min-w-0 items-center rounded-md hover:bg-accent ${collapsed ? RAIL_ROW : "h-10 min-w-0 flex-1 gap-2.5 px-2"}`}>
        <Avatar kind="person" size="md" initials={initials} className="border border-border" />
        {!collapsed && <span className="min-w-0 flex-1 truncate text-left text-[13px] font-medium">{accountName}</span>}
      </button>
      {!collapsed && <button type="button" aria-label="Settings" title="Settings" onClick={() => { setOpen(false); onSettings(); }}
        className="inline-flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground"><Settings className="size-4" /></button>}
    </div>
  );
}
