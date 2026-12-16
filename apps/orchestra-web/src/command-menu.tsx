import { useEffect, useMemo, useRef, useState } from "react";
import { Columns3, FileText, Folder, Hash, Inbox, MessageCircle, Plus, Search, Settings, X, type LucideIcon } from "lucide-react";
import { KeyCap, KeySequence } from "@orchestra/ui-session/components/ui/key-cap.tsx";
import { filterCommandEntries, filterGlobalShortcuts, type RegistryContext, type ShortcutEntry } from "./shortcut-registry.ts";

const DEFAULT_GROUPS = ["Create", "Go to", "Work items"] as const;
const SEARCH_GROUPS = ["Create", "Pages", "Work items", "Threads", "Pull requests", "Go to"] as const;

function displayGroup(entry: ShortcutEntry, searching: boolean): string {
  if (entry.group === "Create, from any page") return "Create";
  if (entry.group === "Focused item") return entry.category === "thread" ? "Threads" : "Work items";
  if (entry.group === "This work item") return "Work items";
  if (entry.group === "Go to") {
    if (entry.id === "my-threads" || entry.id === "work") return "Go to";
    if (entry.category === "work") return "Work items";
    if (entry.category === "project" || entry.id === "settings") return "Pages";
    if (entry.category === "thread") return searching ? "Threads" : "Go to";
    return "Go to";
  }
  return entry.group;
}

function commandIcon(entry: ShortcutEntry): LucideIcon {
  switch (entry.id) {
    case "new-work-item": return Plus;
    case "new-thread":
    case "my-threads": return MessageCircle;
    case "create-project":
    case "projects-list": return Folder;
    case "inbox": return Inbox;
    case "work": return Columns3;
    case "settings":
    case "current-project-settings": return Settings;
  }
  if (entry.group === "Create, from any page") return FileText;
  switch (entry.category) {
    case "project": return entry.id.includes("settings") ? Settings : Folder;
    case "thread": return MessageCircle;
    case "work": return Hash;
    case "command": return FileText;
  }
}

function shortcutKey(key: string): string {
  if (/^(mod|ctrl|control)$/i.test(key)) return "Ctrl";
  if (/^(meta|cmd|command)$/i.test(key)) return "⌘";
  if (/^esc(ape)?$/i.test(key)) return "Esc";
  if (key === "ArrowUp") return "↑";
  if (key === "ArrowDown") return "↓";
  return key.length === 1 ? key.toUpperCase() : key;
}

function ShortcutHint({ shortcuts }: { shortcuts: readonly string[] }) {
  return <span className="inline-flex shrink-0 items-center gap-2">
    {shortcuts.map((shortcut, index) => <span key={`${shortcut}-${index}`} className="inline-flex items-center gap-2">
      {index > 0 && <span className="text-[11px] text-faint">/</span>}
      <KeySequence keys={shortcut.split(/\s+/).map((stroke, strokeIndex) => (
        <span key={strokeIndex} className="inline-flex items-center gap-1">
          {stroke.split("+").map((key, keyIndex) => <KeyCap key={keyIndex}>{shortcutKey(key)}</KeyCap>)}
        </span>
      ))} />
    </span>)}
  </span>;
}

function CommandGroups({ entries, searching, activeId, onActivate, onSelect }: {
  entries: readonly ShortcutEntry[];
  searching: boolean;
  activeId: string | null;
  onActivate: (entry: ShortcutEntry) => void;
  onSelect: (entry: ShortcutEntry) => void;
}) {
  const grouped = new Map<string, ShortcutEntry[]>();
  for (const entry of entries) {
    const group = displayGroup(entry, searching);
    const rows = grouped.get(group);
    if (rows) rows.push(entry);
    else grouped.set(group, [entry]);
  }
  const order = searching ? SEARCH_GROUPS : DEFAULT_GROUPS;
  const groups: string[] = [...order.filter((group) => grouped.has(group))];
  for (const group of grouped.keys()) if (!groups.includes(group)) groups.push(group);

  return <>
    {groups.map((group) => (
      <div key={group}>
        <h2 className="px-2.5 pt-3 pb-1 text-xs leading-4 text-faint">{group}</h2>
        {grouped.get(group)!.map((entry) => {
          const Icon = commandIcon(entry);
          return <button key={entry.id} type="button" role="option" aria-selected={entry.id === activeId} onMouseEnter={() => onActivate(entry)} onClick={() => onSelect(entry)}
            className={`flex h-8 w-full items-center gap-2.5 rounded-md px-2.5 text-left text-[13px] ${entry.id === activeId ? "bg-selection text-foreground" : "text-foreground hover:bg-accent"}`}>
            <Icon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
            <span className="min-w-0 flex-1 truncate">{entry.label}</span>
            {entry.keys.length > 0 && <ShortcutHint shortcuts={entry.keys} />}
          </button>;
        })}
      </div>
    ))}
  </>;
}

export function CommandMenu({ open, entries, context, projectName, onClose }: {
  open: boolean;
  entries: readonly ShortcutEntry[];
  context: RegistryContext;
  projectName: string | null;
  onClose: () => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const previousFocus = useRef<HTMLElement | null>(null);
  const [query, setQuery] = useState("");
  const [activeId, setActiveId] = useState<string | null>(null);
  const results = useMemo(() => filterCommandEntries(entries, query, context), [entries, query, context]);
  const selectedIndex = Math.max(0, results.findIndex((entry) => entry.id === activeId));

  useEffect(() => {
    if (!open) return;
    previousFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setQuery("");
    setActiveId(null);
    const frame = requestAnimationFrame(() => inputRef.current?.focus());
    return () => {
      cancelAnimationFrame(frame);
      previousFocus.current?.focus();
      previousFocus.current = null;
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        onClose();
      } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        if (results.length === 0) return;
        const direction = event.key === "ArrowDown" ? 1 : -1;
        const next = (selectedIndex + direction + results.length) % results.length;
        setActiveId(results[next]!.id);
      } else if (event.key === "Enter") {
        const selected = results[selectedIndex];
        if (selected) {
          event.preventDefault();
          selected.run();
          onClose();
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, results, selectedIndex, onClose]);

  useEffect(() => {
    if (results.length > 0 && !results.some(({ id }) => id === activeId)) setActiveId(results[0]!.id);
  }, [results, activeId]);

  if (!open) return null;
  return (
    <div className={`fixed inset-0 z-[70] flex items-start justify-center bg-[rgba(20,22,28,0.24)] px-3 ${query.trim() ? "pt-[96px]" : "pt-[120px]"} dark:bg-[rgba(5,6,8,0.6)] md:pl-[240px] md:pr-0`} onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <section role="dialog" aria-modal="true" aria-label="Command menu" className="field-focus flex max-h-[min(482px,calc(100dvh-3rem))] w-full max-w-[640px] flex-col overflow-hidden rounded-lg border border-input bg-popover shadow-[0_12px_32px_rgba(16,18,24,0.12)] dark:shadow-[0_12px_32px_rgba(0,0,0,0.5)]">
        <div className="flex h-12 shrink-0 items-center gap-3 border-b border-border px-4">
          <Search aria-hidden="true" className="size-4 text-faint" />
          <input ref={inputRef} role="combobox" aria-expanded="true" aria-controls="command-results" aria-autocomplete="list" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Type a command or search" className="h-full min-w-0 flex-1 bg-transparent text-[13px] placeholder:text-faint" />
          {projectName && <span className="flex shrink-0 items-center gap-1.5 text-xs text-faint"><span aria-hidden="true" className="flex size-4 items-center justify-center rounded-[4px] border border-border bg-muted text-[9px] font-medium text-muted-foreground">{projectName.slice(0, 1).toUpperCase()}</span>in {projectName}</span>}
        </div>
        <div id="command-results" role="listbox" aria-label="Commands" className="scrollbar-thin gutter-stable min-h-0 flex-1 overflow-y-auto px-1.5 pt-1 pb-2">
          {results.length === 0 && <p className="px-3 py-8 text-center text-sm text-muted-foreground">No matching commands.</p>}
          <CommandGroups entries={results} searching={query.trim().length > 0} activeId={activeId}
            onActivate={(entry) => setActiveId(entry.id)} onSelect={(entry) => { entry.run(); onClose(); }} />
        </div>
        <footer className="flex h-9 shrink-0 items-center gap-4 border-t border-border px-4 text-xs text-faint">
          <span className="inline-flex items-center gap-1.5"><span className="inline-flex gap-1"><KeyCap>↑</KeyCap><KeyCap>↓</KeyCap></span>move</span>
          <span className="inline-flex items-center gap-1.5"><KeyCap>Enter</KeyCap>open</span>
          <span className="ml-auto inline-flex items-center gap-1.5"><KeyCap>Esc</KeyCap>close</span>
        </footer>
      </section>
    </div>
  );
}

export function ShortcutSheet({ open, entries, context, onClose }: {
  open: boolean;
  entries: readonly ShortcutEntry[];
  context: RegistryContext;
  onClose: () => void;
}) {
  const shortcuts = useMemo(() => filterGlobalShortcuts(entries, context), [entries, context]);
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);
  useEffect(() => {
    if (!open) return;
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    closeButtonRef.current?.focus();
    return () => previousFocus?.focus();
  }, [open]);

  if (!open) return null;
  return (
    <div className="fixed inset-0 z-[70] flex items-center justify-center bg-black/40 px-3 py-6" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <section role="dialog" aria-modal="true" aria-labelledby="shortcut-sheet-title" className="flex max-h-full w-full max-w-2xl flex-col overflow-hidden rounded-xl border border-border bg-background shadow-2xl">
        <header className="flex shrink-0 items-center gap-3 border-b border-border px-5 py-4">
          <div className="min-w-0 flex-1"><h2 id="shortcut-sheet-title" className="font-semibold">Keyboard shortcuts</h2><p className="mt-1 text-xs text-muted-foreground">Shortcuts are inactive while you type in a text field.</p></div>
          <button ref={closeButtonRef} type="button" aria-label="Close keyboard shortcuts" onClick={onClose} className="rounded-md p-2 text-muted-foreground hover:bg-accent"><X className="size-4" /></button>
        </header>
        <ul className="scrollbar-thin gutter-stable min-h-0 flex-1 divide-y overflow-y-auto px-5">
          {shortcuts.map((entry) => <li key={entry.id} className="flex min-h-11 items-center gap-4 py-2">
            <span className="min-w-0 flex-1 text-sm">{entry.label}</span>
            <ShortcutHint shortcuts={entry.keys} />
          </li>)}
        </ul>
        <footer className="border-t border-border px-5 py-3 text-xs text-muted-foreground">Press ? to show this list.</footer>
      </section>
    </div>
  );
}
