export type RegistryContext = "global" | "project";
export type RegistryGroup = "Create" | "Go to";
export type RegistryCategory = "command" | "project" | "chat" | "work";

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
export interface RegistryWorkItem { id: string; projectId: string; title: string }

export interface RegistryActions {
  openCommandMenu: () => void;
  openShortcutSheet: () => void;
  closeOverlays: () => void;
  newChat: () => void;
  newWorkItem: () => void;
  createProject: () => void;
  openProjectsListing: () => void;
  openNeedsYou: () => void;
  openChats: () => void;
  focusFirstProject: () => void;
  openSettings: () => void;
  toggleSidebar: () => void;
  openProject: (projectId: string) => void;
  openChat: (projectId: string, chatId: string) => void;
  openProjectSettings: (projectId: string) => void;
  openWorkItem: (projectId: string, itemId: string) => void;
}

export interface RegistryInput {
  projects: readonly RegistryProject[];
  chats: readonly RegistryChat[];
  workItems: readonly RegistryWorkItem[];
  currentProjectId?: string;
  canCreateWorkItem?: boolean;
  actions: RegistryActions;
}

const globalContext: readonly RegistryContext[] = ["global"];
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
export function createShortcutRegistry({ projects, chats, workItems, currentProjectId, canCreateWorkItem, actions }: RegistryInput): ShortcutEntry[] {
  const entries: ShortcutEntry[] = [
    entry("command-menu", "Open command menu", ["Mod+K"], "Create", "command", actions.openCommandMenu, { globalShortcut: true }),
    entry("shortcut-sheet", "Keyboard shortcuts", ["?"], "Create", "command", actions.openShortcutSheet, { globalShortcut: true }),
    entry("escape", "Close open menu or drawer", ["Esc"], "Create", "command", actions.closeOverlays, { globalShortcut: true }),
    entry("new-chat", "New chat", ["n"], "Create", "command", actions.newChat, { menu: true, globalShortcut: true }),
    entry("needs-you", "Needs you", ["g n"], "Go to", "command", actions.openNeedsYou, { menu: true, globalShortcut: true }),
    entry("chats", "Chats", ["g c"], "Go to", "chat", actions.openChats, { menu: true, globalShortcut: true }),
    entry("projects-focus", "Focus first project", ["g p"], "Go to", "project", actions.focusFirstProject, { globalShortcut: true }),
    entry("settings", "Settings", ["g s"], "Go to", "command", actions.openSettings, { menu: true, globalShortcut: true }),
    entry("sidebar-toggle", "Collapse or open the sidebar", ["["], "Create", "command", actions.toggleSidebar, { globalShortcut: true }),
    entry("projects-list", "Archived projects", ["Enter"], "Go to", "project", actions.openProjectsListing, { menu: true }),
    entry("create-project", "New project", ["Enter"], "Create", "command", actions.createProject, { menu: true }),
  ];

  if (currentProjectId) {
    if (canCreateWorkItem) entries.push(entry("new-work-item", "New work item", ["c"], "Create", "work", actions.newWorkItem, {
      contexts: projectContext,
      menu: true,
      globalShortcut: true,
    }));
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

  for (const chat of chats) {
    entries.push(entry(`chat:${chat.projectId}:${chat.id}`, chat.title, ["Enter"], "Go to", "chat", () => actions.openChat(chat.projectId, chat.id), { menu: true }));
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

/** Cmd/Ctrl+K and Escape remain available while typing; other global keys do not. */
export function shouldHandleShortcutInTarget(event: ShortcutKeyEvent, target: unknown): boolean {
  if (!isTextEntryTarget(target)) return true;
  const key = normalizeKey(event.key);
  return key === "escape" || (key === "k" && Boolean(event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey);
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
  const prefix = /^([pcw])\s+/i.exec(search);
  if (prefix) {
    category = prefix[1]!.toLowerCase() === "p" ? "project" : prefix[1]!.toLowerCase() === "c" ? "chat" : "work";
    search = search.slice(prefix[0].length);
  } else if (search.startsWith(">")) {
    category = "command";
    search = search.slice(1).trimStart();
  }
  const needle = search.trim().toLowerCase();
  return entries.filter((candidate) => candidate.menu
    && (candidate.contexts.includes("global") || candidate.contexts.includes(context))
    && (!category || candidate.category === category)
    && (!needle || candidate.label.toLowerCase().includes(needle)));
}

export function filterGlobalShortcuts(entries: readonly ShortcutEntry[], context: RegistryContext): ShortcutEntry[] {
  return entries.filter((candidate) => candidate.globalShortcut
    && (candidate.contexts.includes("global") || candidate.contexts.includes(context)));
}

export type ShortcutStep =
  | { kind: "matched"; entry: ShortcutEntry }
  | { kind: "pending"; first: KeyStroke }
  | { kind: "none" };

/** Resolve one key press, retaining a first chord stroke only when a registered chord starts with it. */
export function advanceShortcut(
  entries: readonly ShortcutEntry[],
  event: ShortcutKeyEvent,
  context: RegistryContext,
  pending: KeyStroke | null = null,
): ShortcutStep {
  const shortcuts = filterGlobalShortcuts(entries, context);
  if (pending) {
    const chord = shortcuts.find((candidate) => {
      const sequence = parseKeySequence(candidate.keys[0] ?? "");
      return sequence.length === 2 && strokeMatches(sequence[0]!, pending) && strokeMatches(sequence[1]!, event);
    });
    if (chord) return { kind: "matched", entry: chord };
  }
  const direct = shortcuts.find((candidate) => {
    const sequence = parseKeySequence(candidate.keys[0] ?? "");
    return sequence.length === 1 && strokeMatches(sequence[0]!, event);
  });
  if (direct) return { kind: "matched", entry: direct };
  const chord = shortcuts.find((candidate) => {
    const sequence = parseKeySequence(candidate.keys[0] ?? "");
    return sequence.length === 2 && strokeMatches(sequence[0]!, event);
  });
  return chord ? { kind: "pending", first: parseKeySequence(chord.keys[0]!)[0]! } : { kind: "none" };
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
