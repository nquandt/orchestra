import { Box, ExternalLink, FolderKanban, House, LayoutList, Plus, Settings, type LucideIcon } from "lucide-react";
import type { Route } from "./route.ts";

export interface NavigationItemSpec {
  label: string;
  active: boolean;
  href?: string;
  icon: LucideIcon;
  action?: "new-session";
  external?: boolean;
}

export function orchestraNavigationItems(route: Route, canCreateSession: boolean, sandConsoleUrl: string | null = null): NavigationItemSpec[] {
  const items: NavigationItemSpec[] = [
    { label: "Home", active: route.page === "home", href: "#/", icon: House },
    { label: "Sessions", active: route.page === "sessions" || route.page === "session", href: "#/sessions", icon: LayoutList },
  ];
  if (canCreateSession) items.push({
    label: "New session",
    active: route.page === "session-new" || route.page === "session-new-select",
    icon: Plus,
    action: "new-session",
  });
  items.push({ label: "Sandboxes", active: route.page === "sandboxes", href: "#/sandboxes", icon: Box });
  items.push({
    label: "Projects",
    active: route.page === "projects" || route.page === "project" || route.page === "item",
    href: "#/projects",
    icon: FolderKanban,
  });
  items.push({
    label: "Settings",
    active: route.page === "settings",
    href: "#/settings",
    icon: Settings,
  });
  if (sandConsoleUrl) items.push({
    label: "Sand console",
    active: false,
    href: sandConsoleUrl,
    icon: ExternalLink,
    external: true,
  });
  return items;
}
