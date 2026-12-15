import { FolderKanban, MessageSquare, Settings, type LucideIcon } from "lucide-react";
import type { Route } from "./route.ts";

export interface NavigationItemSpec {
  label: string;
  active: boolean;
  href: string;
  icon: LucideIcon;
}

export function orchestraNavigationItems(route: Route): NavigationItemSpec[] {
  return [
    {
      label: "Chats",
      active: route.page === "home" || route.page === "new-chat" || route.page === "lead-thread" || (route.page === "project" && route.tab === "chats"),
      href: "#/",
      icon: MessageSquare,
    },
    {
      label: "Projects",
      active: route.page === "projects" || (route.page === "project" && route.tab !== "chats") || route.page === "item" || route.page === "session",
      href: "#/projects",
      icon: FolderKanban,
    },
    {
      label: "Settings",
      active: route.page === "settings",
      href: "#/settings",
      icon: Settings,
    },
  ];
}

/** The wide application frame always keeps the chat list open. */
export function sidebarFor(_route: Route): "chats" {
  return "chats";
}
