import {
  Activity,
  Bot,
  FolderGit2,
  GitBranch,
  KanbanSquare,
  MessagesSquare,
  ScrollText,
  Users,
  type LucideIcon,
} from 'lucide-react';

export interface NavItem {
  to: string;
  label: string;
  icon: LucideIcon;
  /** A home for a surface access-control phase 8 still owes. Marked, not hidden. */
  planned?: boolean;
}

export interface NavGroup {
  label: string;
  items: NavItem[];
}

/**
 * The navigation, grouped and weighted.
 *
 * The six tabs it replaces were flat and equal — Jobs, Sessions, Tasks, Projects,
 * Repos, Events all at one level — which said that browsing the repo registry is
 * as central as watching an agent work. It is not. "Work" is what the product is
 * for; the rest is setup and observation.
 *
 * The Organisation group is WQ-04's answer: teams, grants, audit and agent
 * administration get a home now so they land as pages later rather than as four
 * more top-level tabs. They are marked `planned` and their pages say plainly that
 * they are not built and point at the `orca` command that does the job today —
 * they deliberately make no API call, so they cannot produce a 403 for a member
 * who would not be allowed to read the real thing anyway.
 */
export const NAV: NavGroup[] = [
  {
    label: 'Work',
    items: [
      { to: '/sessions', label: 'Sessions', icon: MessagesSquare },
      { to: '/jobs', label: 'Jobs', icon: Bot },
      { to: '/tasks', label: 'Tasks', icon: KanbanSquare },
    ],
  },
  {
    label: 'Catalog',
    items: [
      { to: '/projects', label: 'Projects', icon: FolderGit2 },
      { to: '/repos', label: 'Repos', icon: GitBranch },
    ],
  },
  {
    label: 'Activity',
    items: [{ to: '/events', label: 'Events', icon: Activity }],
  },
  {
    label: 'Organisation',
    items: [
      { to: '/teams', label: 'Teams', icon: Users, planned: true },
      { to: '/audit', label: 'Audit', icon: ScrollText, planned: true },
      { to: '/agents', label: 'Agents', icon: Bot, planned: true },
    ],
  },
];

/** Human labels for the first path segment, used by the breadcrumb. */
export const SECTION_LABEL: Record<string, string> = Object.fromEntries(
  NAV.flatMap((g) => g.items).map((i) => [i.to.slice(1), i.label]),
);
