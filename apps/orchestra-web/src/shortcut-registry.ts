import type { TrackingMode, WorkState } from "@orchestra/orchestra-contract";
import { statusMoves, type StatusAction } from "./work-item-model.ts";

export type RegistryContext = "global" | "project";
/**
 * The groups of the command menu, in menu order. This work item: the item of the open flyout or of the work item page.
 * General: entries that are only keys (not in the menu).
 */
export const REGISTRY_GROUPS = ["This work item", "Focused item", "Create, from any page", "Go to", "General"] as const;
export type RegistryGroup = typeof REGISTRY_GROUPS[number];
export type RegistryCategory = "command" | "project" | "thread" | "work";
export type WorkItemShortcut = "focus-next" | "focus-previous" | "peek" | "close-peek" | "open" | "promote" | "start" | "done" | "return" | "open-pull-request" | "cancel" | "edit" | "start-thread" | "copy-link";
/** Where the work item of the shortcuts is: a focused card of the board, the open flyout, or the work item page. */
export type WorkItemView = "card" | "flyout" | "page";
export type ChatShortcut = "focus-next" | "focus-previous" | "open" | "preview" | "archive" | "stop" | "rename" | "toggle-visibility";

export interface ShortcutEntry {
  id: string;
  label: string;
  keys: readonly string[];
  contexts: readonly RegistryContext[];
  group: RegistryGroup;
  category: RegistryCategory;
  menu: boolean;
  globalShortcut: boolean;
  run: () => void;
}

export interface RegistryProject { id: string; name: string }
export interface RegistryChat { id: string; projectId: string; title: string }
export interface RegistryWorkItem {
  id: string;
  projectId: string;
  title: string;
  state?: string;
  hasPullRequest?: boolean;
  /** The tracking mode of its project: Simple issues name the status Open or Closed. */
  trackingMode?: TrackingMode;
  /** "Start a thread about this" applies (a proposed or ready item with no live agent run). */
  canStartThread?: boolean;
}
/** A chat row of the sidebar that has the keyboard focus. */
export interface RegistryFocusedChat extends RegistryChat { canArchive: boolean }
/** The chat that the chat view shows. */
export interface RegistryCurrentChat extends RegistryChat {
  canArchive: boolean;
  canRename: boolean;
  canStop: boolean;
  /** The current visibility when the person may change it, else null. */
  visibility: "private" | "project" | null;
}
export interface RegistryActions {
  openCommandMenu: () => void;
  openShortcutSheet: () => void;
  closeOverlays: () => void;
  /** A new thread in the project (the New thread page preselects it). */
  newThread: (projectId?: string) => void;
  /** The board of the project, with the new work item form open. */
  newWorkItem: (projectId: string) => void;
  createProject: () => void;
  openProjectsListing: () => void;
  openInbox: () => void;
  openMyThreads: () => void;
  openWork: (projectId: string) => void;
  focusFirstProject: () => void;
  openSettings: () => void;
  toggleSidebar: () => void;
  openProject: (projectId: string) => void;
  openThread: (projectId: string, threadId: string) => void;
  openProjectSettings: (projectId: string) => void;
  openWorkItem: (projectId: string, itemId: string) => void;
  workItemShortcut: (action: WorkItemShortcut) => void;
  chatShortcut: (action: ChatShortcut, chat: RegistryChat) => void;
}

export interface RegistryInput {
  projects: readonly RegistryProject[];
  threads: readonly RegistryChat[];
  workItems: readonly RegistryWorkItem[];
  currentProjectId?: string;
  /** The project of New work item and New thread: the current page's project when the person may write to it, else a default (`defaultCreateProjectId`). None: New work item is not offered. */
  createProjectId?: string;
  /** The project of Go to Work (`defaultGoToProjectId`). None: Go to Work is not offered. */
  workProjectId?: string;
  focusedWorkItem?: RegistryWorkItem;
  /** Where the focused work item is (default: a card). The flyout and the page list it as "This work item". */
  workItemView?: WorkItemView;
  canWriteFocusedWorkItem?: boolean;
  dispatchEnabled?: boolean;
  focusedChat?: RegistryFocusedChat;
  /** The keyboard focus is on a chat row of the sidebar: the list keys apply. */
  chatListFocused?: boolean;
  currentChat?: RegistryCurrentChat;
  actions: RegistryActions;
}

const globalContext: readonly RegistryContext[] = ["global"];
/** The entry ID and the keys of each status change. */
const STATUS_ENTRY: Record<StatusAction, { id: string; keys: readonly string[] }> = {
  promote: { id: "promote", keys: ["r"] },
  done: { id: "done", keys: ["d"] },
  return: { id: "return", keys: ["Shift+R"] },
  cancel: { id: "cancel", keys: ["Backspace"] },
};
const projectContext: readonly RegistryContext[] = ["project"];

function entry(
  id: string,
  label: string,
  keys: readonly string[],
  group: RegistryGroup,
  category: RegistryCategory,
  run: () => void,
  options: { contexts?: readonly RegistryContext[]; menu?: boolean; globalShortcut?: boolean } = {},
): ShortcutEntry {
  return {
    id,
    label,
    keys,
    contexts: options.contexts ?? globalContext,
    group,
    category,
    menu: options.menu ?? false,
    globalShortcut: options.globalShortcut ?? false,
    run,
  };
}

/** Build the shell's complete action registry from app data and injected actions. */
export function createShortcutRegistry({ projects, threads, workItems, currentProjectId, createProjectId, workProjectId, focusedWorkItem, workItemView = "card", canWriteFocusedWorkItem, dispatchEnabled, focusedChat, chatListFocused, currentChat, actions }: RegistryInput): ShortcutEntry[] {
  const focusedEntries: ShortcutEntry[] = [];
  if (focusedChat) {
    const listKeys = Boolean(chatListFocused);
    const chat = { id: focusedChat.id, projectId: focusedChat.projectId, title: focusedChat.title };
    const addChat = (id: string, label: string, keys: readonly string[], action: ChatShortcut, menu = true) => {
      focusedEntries.push(entry(`thread-list:${id}`, label, keys, "Focused item", "thread", () => actions.chatShortcut(action, chat), {
        menu, globalShortcut: listKeys,
      }));
    };
    addChat("next", "Focus next thread", ["j", "ArrowDown"], "focus-next", false);
    addChat("previous", "Focus previous thread", ["k", "ArrowUp"], "focus-previous", false);
    addChat("open", "Open thread", ["Enter"], "open");
    addChat("preview", "Show the last message", ["Space"], "preview");
    if (focusedChat.canArchive) addChat("archive", "Archive thread", ["e"], "archive");
  }
  if (currentChat) {
    const chat = { id: currentChat.id, projectId: currentChat.projectId, title: currentChat.title };
    const addCurrent = (id: string, label: string, keys: readonly string[], action: ChatShortcut, globalShortcut = false) => {
      focusedEntries.push(entry(`current-thread:${id}`, label, keys, "Focused item", "thread", () => actions.chatShortcut(action, chat), {
        menu: true, globalShortcut,
      }));
    };
    if (currentChat.canStop) addCurrent("stop", "Stop the lead", ["Esc Esc"], "stop");
    if (currentChat.canRename) addCurrent("rename", "Rename thread", [], "rename");
    if (currentChat.visibility !== null) {
      addCurrent("visibility", currentChat.visibility === "project" ? "Make thread private" : "Share thread with project", ["Shift+S"], "toggle-visibility", true);
    }
    if (currentChat.canArchive && !(focusedChat?.id === currentChat.id && focusedChat.projectId === currentChat.projectId && focusedChat.canArchive)) {
      addCurrent("archive", "Archive thread", [], "archive");
    }
  }
  if (focusedWorkItem) {
    const group: RegistryGroup = workItemView === "card" ? "Focused item" : "This work item";
    const navigation: ShortcutEntry[] = [];
    const itemActions: ShortcutEntry[] = [];
    const add = (list: ShortcutEntry[], id: string, label: string, keys: readonly string[], action: WorkItemShortcut, menu = true) => {
      list.push(entry(`focused-work:${id}`, label, keys, group, "work", () => actions.workItemShortcut(action), {
        contexts: projectContext, menu, globalShortcut: true,
      }));
    };
    // The page of the item has no flyout and no list to move in.
    if (workItemView !== "page") {
      add(navigation, "peek", workItemView === "flyout" ? "Close the flyout" : "Open the flyout", ["Space"], "peek");
      add(navigation, "open", "Open full page", ["Enter"], "open");
      add(navigation, "next", "Focus next work item", ["j", "ArrowDown"], "focus-next", false);
      add(navigation, "previous", "Focus previous work item", ["k", "ArrowUp"], "focus-previous", false);
    }
    const state = focusedWorkItem.state as WorkState | undefined;
    const write = Boolean(canWriteFocusedWorkItem);
    if (write && focusedWorkItem.canStartThread) add(itemActions, "thread", "Start a thread about this", ["l"], "start-thread");
    if (write && state === "ready" && dispatchEnabled) add(itemActions, "start", "Start agent run", ["s"], "start");
    if (write && state) {
      for (const move of statusMoves(state, focusedWorkItem.trackingMode ?? "workflow")) {
        add(itemActions, STATUS_ENTRY[move.action].id, `Change status to ${move.label}`, STATUS_ENTRY[move.action].keys, move.action);
      }
    }
    if (focusedWorkItem.hasPullRequest) add(itemActions, "pull-request", "Open first pull request", ["o"], "open-pull-request");
    if (write && state !== "done" && state !== "cancelled") add(itemActions, "edit", "Edit work item", ["e"], "edit");
    add(itemActions, "copy-link", "Copy link", [], "copy-link");
    // A focused card lists how to open it first; the flyout and the page list what to do with the item first.
    focusedEntries.push(...(workItemView === "card" ? [...navigation, ...itemActions] : [...itemActions, ...navigation]));
  }
  const entries: ShortcutEntry[] = [
    ...focusedEntries,
    entry("command-menu", "Open command menu", ["Mod+K"], "General", "command", actions.openCommandMenu, { globalShortcut: true }),
    entry("shortcut-sheet", "Keyboard shortcuts", ["?"], "General", "command", actions.openShortcutSheet, { globalShortcut: true }),
    entry("escape", "Close open menu or drawer", ["Esc"], "General", "command", actions.closeOverlays, { globalShortcut: true }),
  ];
  // Create, from any page: the project is the current page's project (or a default when the page has none).
  if (createProjectId) {
    entries.push(entry("new-work-item", "New work item", ["c"], "Create, from any page", "work", () => actions.newWorkItem(createProjectId), { menu: true, globalShortcut: true }));
  }
  entries.push(
    entry("new-thread", "New thread", ["n"], "Create, from any page", "command", () => actions.newThread(createProjectId), { menu: true, globalShortcut: true }),
    entry("create-project", "New project", ["Enter"], "Create, from any page", "command", actions.createProject, { menu: true }),
    entry("inbox", "Inbox", ["g i"], "Go to", "command", actions.openInbox, { menu: true, globalShortcut: true }),
    entry("my-threads", "My threads", ["g t"], "Go to", "thread", actions.openMyThreads, { menu: true, globalShortcut: true }),
  );
  if (workProjectId) entries.push(entry("work", "Work", ["g w"], "Go to", "work", () => actions.openWork(workProjectId), { menu: true, globalShortcut: true }));
  entries.push(
    entry("projects-focus", "Focus first project", ["g p"], "Go to", "project", actions.focusFirstProject, { globalShortcut: true }),
    entry("settings", "Settings", ["g s"], "Go to", "command", actions.openSettings, { menu: true, globalShortcut: true }),
    entry("sidebar-toggle", "Collapse or open the sidebar", ["["], "General", "command", actions.toggleSidebar, { globalShortcut: true }),
    entry("projects-list", "Archived projects", ["Enter"], "Go to", "project", actions.openProjectsListing, { menu: true }),
  );
  if (currentProjectId) {
    entries.push(entry("current-project-settings", "Project settings", ["Enter"], "Go to", "project", () => actions.openProjectSettings(currentProjectId), { menu: true, contexts: projectContext }));
    for (const item of workItems.filter((candidate) => candidate.projectId === currentProjectId)) {
      entries.push(entry(`work-item:${item.projectId}:${item.id}`, item.title, ["Enter"], "Go to", "work", () => actions.openWorkItem(item.projectId, item.id), { menu: true, contexts: projectContext }));
    }
  }

  for (const [index, project] of projects.entries()) {
    const number = index < 9 ? String(index + 1) : null;
    entries.push(entry(`project:${project.id}`, project.name, [number ?? "Enter"], "Go to", "project", () => actions.openProject(project.id), {
      menu: true,
      globalShortcut: number !== null,
    }));
  }

  for (const thread of threads) {
    entries.push(entry(`thread:${thread.projectId}:${thread.id}`, thread.title, ["Enter"], "Go to", "thread", () => actions.openThread(thread.projectId, thread.id), { menu: true }));
  }
  return entries;
}

export interface KeyStroke {
  key: string;
  mod: boolean;
  ctrl: boolean;
  meta: boolean;
  shift: boolean;
  alt: boolean;
}

export interface ShortcutKeyEvent {
  key: string;
  ctrlKey?: boolean;
  metaKey?: boolean;
  shiftKey?: boolean;
  altKey?: boolean;
}

function normalizeKey(key: string): string {
  const lower = key.toLowerCase();
  if (lower === "esc" || lower === "escape") return "escape";
  if (lower === "space" || key === " ") return "space";
  if (lower === "return") return "enter";
  return lower;
}

export function parseKeySequence(sequence: string): KeyStroke[] {
  const tokens = sequence.trim().split(/\s+/).filter(Boolean);
  return tokens.map((token) => {
    const parts = token.split("+");
    const keyPart = parts.pop() ?? "";
    if (!keyPart) throw new Error(`Invalid shortcut sequence: ${sequence}`);
    const modifiers = { mod: false, ctrl: false, meta: false, shift: false, alt: false };
    for (const part of parts) {
      const modifier = part.toLowerCase();
      if (modifier === "mod") modifiers.mod = true;
      else if (modifier === "ctrl" || modifier === "control") modifiers.ctrl = true;
      else if (modifier === "meta" || modifier === "cmd" || modifier === "command") modifiers.meta = true;
      else if (modifier === "shift") modifiers.shift = true;
      else if (modifier === "alt" || modifier === "option") modifiers.alt = true;
      else throw new Error(`Unknown shortcut modifier: ${part}`);
    }
    const key = normalizeKey(keyPart);
    if (key === "?") modifiers.shift = true;
    return { key, ...modifiers };
  });
}

const NON_TEXT_INPUT_TYPES: Record<string, true> = { button: true, checkbox: true, color: true, file: true, image: true, radio: true, range: true, reset: true, submit: true };

export function isTextEntryTarget(target: unknown): boolean {
  if (!target || typeof target !== "object") return false;
  const element = target as { tagName?: unknown; type?: unknown; isContentEditable?: unknown; getAttribute?: (name: string) => string | null };
  if (element.isContentEditable === true) return true;
  const tagName = typeof element.tagName === "string" ? element.tagName.toLowerCase() : "";
  if (tagName === "input") {
    const type = typeof element.type === "string" ? element.type.toLowerCase() : "text";
    return NON_TEXT_INPUT_TYPES[type] !== true;
  }
  const role = element.getAttribute?.("role");
  return tagName === "textarea" || tagName === "select" || role === "textbox" || role === "searchbox" || role === "combobox";
}

/** Buttons and similar controls act on Enter and Space; a link acts only on Enter. */
function isNativeActivationTarget(target: unknown, key: string): boolean {
  if (!target || typeof target !== "object") return false;
  const element = target as { tagName?: unknown; type?: unknown; getAttribute?: (name: string) => string | null };
  const tagName = typeof element.tagName === "string" ? element.tagName.toLowerCase() : "";
  const role = element.getAttribute?.("role");
  if (tagName === "a" || role === "link") return key === "enter";
  if (tagName === "button" || tagName === "summary") return true;
  if (tagName === "input") {
    const type = typeof element.type === "string" ? element.type.toLowerCase() : "text";
    return NON_TEXT_INPUT_TYPES[type] === true;
  }
  return role === "button" || role === "checkbox" || role === "radio" || role === "menuitem" || role === "option";
}

/** Cmd/Ctrl+K and Escape remain available while typing; native controls keep Enter and Space (links keep only Enter). */
export function shouldHandleShortcutInTarget(event: ShortcutKeyEvent, target: unknown): boolean {
  const key = normalizeKey(event.key);
  if (isTextEntryTarget(target)) return key === "escape" || (key === "k" && Boolean(event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey);
  if ((key === "enter" || key === "space") && isNativeActivationTarget(target, key)
    && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) return false;
  return true;
}

function strokeMatches(expected: KeyStroke, actual: ShortcutKeyEvent): boolean {
  if (expected.key !== normalizeKey(actual.key)) return false;
  const hasCommand = Boolean(actual.metaKey || actual.ctrlKey);
  if (expected.mod ? !hasCommand : hasCommand) return false;
  if (expected.ctrl !== Boolean(actual.ctrlKey) && !expected.mod) return false;
  if (expected.meta !== Boolean(actual.metaKey) && !expected.mod) return false;
  return expected.shift === Boolean(actual.shiftKey) && expected.alt === Boolean(actual.altKey);
}

export function filterCommandEntries(entries: readonly ShortcutEntry[], query: string, context: RegistryContext): ShortcutEntry[] {
  let category: RegistryCategory | null = null;
  let search = query.trimStart();
  const prefix = /^([ptw])\s+/i.exec(search);
  if (prefix) {
    category = prefix[1]!.toLowerCase() === "p" ? "project" : prefix[1]!.toLowerCase() === "t" ? "thread" : "work";
    search = search.slice(prefix[0].length);
  } else if (search.startsWith(">")) {
    category = "command";
    search = search.slice(1).trimStart();
  }
  const needle = search.trim().toLowerCase();
  // In group order, as the menu shows them: the arrow keys then move down the list as it is on screen.
  return entries.filter((candidate) => candidate.menu
    && (candidate.contexts.includes("global") || candidate.contexts.includes(context))
    && (!category || candidate.category === category)
    && (!needle || candidate.label.toLowerCase().includes(needle)))
    .sort((a, b) => REGISTRY_GROUPS.indexOf(a.group) - REGISTRY_GROUPS.indexOf(b.group));
}

export function filterGlobalShortcuts(entries: readonly ShortcutEntry[], context: RegistryContext): ShortcutEntry[] {
  return entries.filter((candidate) => candidate.globalShortcut
    && (candidate.contexts.includes("global") || candidate.contexts.includes(context)));
}

export type ShortcutStep =
  | { kind: "matched"; entry: ShortcutEntry }
  | { kind: "pending"; first: KeyStroke }
  | { kind: "none" };

function matchingSequence(candidate: ShortcutEntry, length: number, event: ShortcutKeyEvent, first?: KeyStroke): KeyStroke[] | null {
  for (const keys of candidate.keys) {
    const sequence = parseKeySequence(keys);
    if (sequence.length !== length) continue;
    if (first && !strokeMatches(sequence[0]!, first)) continue;
    const eventIndex = first ? length - 1 : length === 2 ? 0 : length - 1;
    if (!strokeMatches(sequence[eventIndex]!, event)) continue;
    return sequence;
  }
  return null;
}

/** Resolve one key press, retaining a first chord stroke only when a registered chord starts with it. */
export function advanceShortcut(
  entries: readonly ShortcutEntry[],
  event: ShortcutKeyEvent,
  context: RegistryContext,
  pending: KeyStroke | null = null,
): ShortcutStep {
  const shortcuts = filterGlobalShortcuts(entries, context);
  if (pending) {
    const chord = shortcuts.find((candidate) => matchingSequence(candidate, 2, event, pending) !== null);
    if (chord) return { kind: "matched", entry: chord };
  }
  const direct = shortcuts.find((candidate) => matchingSequence(candidate, 1, event) !== null);
  if (direct) return { kind: "matched", entry: direct };
  for (const candidate of shortcuts) {
    const sequence = matchingSequence(candidate, 2, event);
    if (sequence) return { kind: "pending", first: sequence[0]! };
  }
  return { kind: "none" };
}

export function formatShortcut(sequence: string): string {
  return sequence.split(/\s+/).map((token) => {
    if (token.toLowerCase() === "?") return "?";
    const parts = token.split("+");
    const key = parts.pop() ?? token;
    const modifiers = parts.map((part) => {
      const lower = part.toLowerCase();
      return lower === "mod" ? "⌘/Ctrl" : lower === "meta" || lower === "cmd" || lower === "command" ? "⌘" : lower === "ctrl" || lower === "control" ? "Ctrl" : lower === "shift" ? "Shift" : lower === "alt" || lower === "option" ? "Alt" : part;
    });
    modifiers.push(key.length === 1 ? key.toUpperCase() : key === "Esc" ? "Esc" : key);
    return modifiers.join("+");
  }).join(" then ");
}
