import { useEffect, useMemo, useRef, useState } from "react";
import { CornerDownLeft, Search, X } from "lucide-react";
import { filterCommandEntries, filterGlobalShortcuts, formatShortcut, type RegistryContext, type ShortcutEntry } from "./shortcut-registry.ts";

export function CommandMenu({ open, entries, context, onClose }: {
  open: boolean;
  entries: readonly ShortcutEntry[];
  context: RegistryContext;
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
  const groups = ["Focused item", "Create", "Go to"] as const;
  return (
    <div className="fixed inset-0 z-[70] flex items-start justify-center bg-black/40 px-3 pt-[12vh]" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <section role="dialog" aria-modal="true" aria-label="Command menu" className="flex max-h-[min(34rem,calc(100dvh-3rem))] w-full max-w-xl flex-col overflow-hidden rounded-xl border border-border bg-background shadow-2xl">
        <div className="flex h-12 shrink-0 items-center gap-3 border-b border-border px-4">
          <Search aria-hidden="true" className="size-4 text-muted-foreground" />
          <input ref={inputRef} role="combobox" aria-expanded="true" aria-controls="command-results" aria-autocomplete="list" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search commands… (p projects, c chats, w work, > commands)" className="h-full min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-muted-foreground" />
          <button type="button" aria-label="Close command menu" onClick={onClose} className="rounded p-1 text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"><X className="size-4" /></button>
        </div>
        <div id="command-results" role="listbox" aria-label="Commands" className="scrollbar-thin min-h-0 flex-1 overflow-y-auto p-2">
          {results.length === 0 && <p className="px-3 py-8 text-center text-sm text-muted-foreground">No matching commands.</p>}
          {groups.map((group) => {
            const groupEntries = results.filter((entry) => entry.group === group);
            if (groupEntries.length === 0) return null;
            return <div key={group} className="mb-2 last:mb-0">
              <h2 className="px-3 py-1.5 text-[11px] font-semibold tracking-wide text-muted-foreground uppercase">{group}</h2>
              {groupEntries.map((entry) => (
                <button key={entry.id} type="button" role="option" aria-selected={entry.id === activeId} onMouseEnter={() => setActiveId(entry.id)} onClick={() => { entry.run(); onClose(); }}
                  className={`flex min-h-10 w-full items-center gap-3 rounded-md px-3 text-left text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${entry.id === activeId ? "bg-accent text-foreground" : "hover:bg-accent/70"}`}>
                  <span className="min-w-0 flex-1 truncate">{entry.label}</span>
                  {entry.keys.length > 0 && <kbd className="shrink-0 rounded border border-border bg-muted px-1.5 py-0.5 text-[11px] text-muted-foreground">{entry.keys.map(formatShortcut).join(" / ")}</kbd>}
                </button>
              ))}
            </div>;
          })}
        </div>
        <footer className="flex shrink-0 items-center gap-4 border-t border-border px-4 py-2 text-[11px] text-muted-foreground">
          <span className="inline-flex items-center gap-1"><kbd className="rounded border px-1">↑↓</kbd> navigate</span>
          <span className="inline-flex items-center gap-1"><kbd className="rounded border px-1"><CornerDownLeft className="size-3" /></kbd> open</span>
          <span className="ml-auto">Esc close</span>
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
          <button ref={closeButtonRef} type="button" aria-label="Close keyboard shortcuts" onClick={onClose} className="rounded-md p-2 text-muted-foreground hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"><X className="size-4" /></button>
        </header>
        <ul className="scrollbar-thin min-h-0 flex-1 divide-y overflow-y-auto px-5">
          {shortcuts.map((entry) => <li key={entry.id} className="flex min-h-11 items-center gap-4 py-2">
            <span className="min-w-0 flex-1 text-sm">{entry.label}</span>
            <kbd className="shrink-0 rounded border border-border bg-muted px-2 py-1 text-xs text-muted-foreground">{entry.keys.map(formatShortcut).join(" / ")}</kbd>
          </li>)}
        </ul>
        <footer className="border-t border-border px-5 py-3 text-xs text-muted-foreground">Press ? to show this list.</footer>
      </section>
    </div>
  );
}
