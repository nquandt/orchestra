// The transcript: a virtual list over the session store (from spikes/web-stack/react/src/main.tsx).
import { createContext, lazy, memo, Suspense, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import {
  ArrowDown, Ban, Bot, Brain, Check, ChevronRight, Circle, CircleCheck, CircleDot, Layers,
  CircleAlert, Info, ListTodo, Loader2, Timer, TriangleAlert, X,
} from "lucide-react";
import { Markdown } from "../lib/markdown.tsx";
import type { SessionStore } from "@orchestra/client-core/store.ts";
import { attachFollow, showLatest } from "../lib/follow.ts";
import { estimateHeight } from "../lib/estimate.ts";
import type { Item, ToolDetail } from "@orchestra/client-core/types.ts";
import { useTheme } from "../lib/theme.ts";
import { cn } from "../lib/utils.ts";
import { setupSummary, stepsLabel, transcriptRows, type DetailLevel, type TranscriptRow } from "../lib/detail.ts";
import { Status, type StatusState } from "./ui/status.tsx";

const PatchDiff = lazy(() => import("@pierre/diffs/react").then((m) => ({ default: m.PatchDiff })));

const StoreCtx = createContext<SessionStore>(null!);
/** Opens a pane of the side panel by its ID. No value: the page has no side panel, and the transcript shows the full to-do list. */
const OpenPaneCtx = createContext<((paneId: string) => void) | undefined>(undefined);
/** Which tool calls are open. It stays when a row leaves the virtual window. */
const openSet = new Set<string>();
/** Which rows the person closed where they open by default (verbose). */
const closedSet = new Set<string>();

type UserMessage = Extract<Item, { kind: "user_message" }>;
type ToolCallItem = Extract<Item, { kind: "tool_call" }>;

/**
 * How an app shows a transcript: the detail level and its hooks. With no view, the transcript shows each item as its
 * own row, as before.
 */
export interface TranscriptView {
  /** No level: each item is its own row, as with no view. */
  level?: DetailLevel;
  /** A tool call that hands work to another agent: a task in the step counts, and a card (`renderTask`). */
  isTask?: (item: ToolCallItem) => boolean;
  /** The text to show for a user message; null leaves the message out (for example hidden instructions; lib/prompt-text.ts). */
  userText?: (item: UserMessage) => string | null;
  /** A card in place of the tool row of a task; null: the tool row. */
  renderTask?: (item: ToolCallItem) => ReactNode;
}
const ViewCtx = createContext<TranscriptView | undefined>(undefined);

function useItem(store: SessionStore, id: string) {
  useSyncExternalStore((cb) => store.subscribeItem(id, cb), () => store.itemVersion(id));
  return store.items.get(id)!;
}

export function Transcript({ store, focusId, className, onOpenPane, before, view }: { store: SessionStore; focusId?: string; className?: string; onOpenPane?: (paneId: string) => void; before?: ReactNode; view?: TranscriptView }) {
  const ids = useSyncExternalStore(store.subscribeList, () => store.ids);
  const level = view?.level;
  const isTask = view?.isTask;
  const userText = view?.userText;
  // The rows: one per item, or (with a view) the rows of its detail level. An item's kind and the text of a user
  // message do not change after it is added, so the rows change only with the list and the level.
  const rows: TranscriptRow[] = useMemo(() => {
    const hidden = (item: Item) => item.kind === "user_message" && userText !== undefined && userText(item) === null;
    return level
      ? transcriptRows(ids, (id) => store.items.get(id), level, { isTask, hidden })
      : ids.filter((id) => { const item = store.items.get(id); return !item || !hidden(item); }).map((id) => ({ type: "item" as const, key: id, id }));
  }, [ids, level, isTask, userText, store]);
  const scrollRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const followRef = useRef<ReturnType<typeof attachFollow>>(undefined);
  const [latest, setLatest] = useState(false);
  const [flashId, setFlashId] = useState<string>();
  const v = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: (i) => {
      const row = rows[i]!;
      return row.type === "item" ? estimateHeight(store.items.get(row.id), Math.min(scrollRef.current?.clientWidth ?? 800, 820)) : 36;
    },
    getItemKey: (i) => rows[i]!.key,
    overscan: 6,
    paddingStart: 12,
    paddingEnd: 16,
  });

  useEffect(() => {
    const el = scrollRef.current!, content = contentRef.current!;
    const f = attachFollow(el, content);
    followRef.current = f;
    // The Latest button: again on each scroll, and when the box or the content changes size (a resize, a new or a
    // measured row), so a transcript that no longer scrolls drops the button.
    const update = () => setLatest(showLatest(el));
    const ro = new ResizeObserver(update);
    ro.observe(el);
    ro.observe(content);
    el.addEventListener("scroll", update, { passive: true });
    update();
    return () => { f.dispose(); ro.disconnect(); el.removeEventListener("scroll", update); };
  }, []);

  // A link from the search: open the parents, scroll to the item, and flash it.
  useLayoutEffect(() => {
    if (!focusId) return;
    const topIndex = store.indexOf(focusId);
    if (topIndex < 0) return;
    const top = ids[topIndex]!;
    const idx = rows.findIndex((row) => row.type === "item" ? row.id === top : row.ids.includes(top));
    if (idx < 0) return;
    for (const a of store.ancestors(focusId)) openSet.add(a);
    // A folded group opens to show the item.
    if (rows[idx]!.type !== "item") { openSet.add(rows[idx]!.key); closedSet.delete(rows[idx]!.key); }
    if (followRef.current) followRef.current.state.following = false;
    setFlashId(rows[idx]!.key);
    const go = () => v.scrollToIndex(idx, { align: "center" });
    go();
    const t1 = setTimeout(go, 80), t2 = setTimeout(go, 300), t3 = setTimeout(() => setFlashId(undefined), 2600);
    return () => { clearTimeout(t1); clearTimeout(t2); clearTimeout(t3); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusId]);

  const visible = v.getVirtualItems();
  return (
    <StoreCtx.Provider value={store}>
      <ViewCtx.Provider value={view}>
      <OpenPaneCtx.Provider value={onOpenPane}>
      <div className={cn("relative flex min-h-0 flex-1 flex-col", className)}>
        {before}
        {/* A column whose content sits at the bottom (mt-auto) while it is shorter than the box, as in a chat: new rows
            push the older ones up. Once it is taller, the margin is 0 and the box scrolls as before. */}
        <div ref={scrollRef} className="scrollbar-thin gutter-stable-both flex min-h-0 flex-1 flex-col overflow-y-auto [overflow-anchor:none]" data-testid="transcript">
          <div ref={contentRef} className="mt-auto shrink-0" style={{ height: v.getTotalSize(), position: "relative" }}>
            <div style={{ position: "absolute", top: 0, left: 0, width: "100%", transform: `translateY(${visible[0]?.start ?? 0}px)` }}>
              {visible.map((r) => {
                const row = rows[r.index]!;
                return (
                  <div key={r.key} data-index={r.index} data-id={row.type === "item" ? row.id : row.key} ref={v.measureElement} className="mx-auto box-content max-w-reading px-4 py-1 sm:px-6">
                    {/* The level is part of the key: a row's open state starts again at its new default. */}
                    <div key={level ?? ""} className={cn(flashId === row.key && "flash")}>
                      {row.type === "item" ? <Row id={row.id} /> : row.type === "steps" ? <StepsRow row={row} /> : <SetupRow row={row} />}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
        {latest && (
          <button onClick={() => { if (followRef.current) { followRef.current.state.following = true; followRef.current.pin(); } v.scrollToIndex(rows.length - 1, { align: "end" }); }}
            className="absolute bottom-3 left-1/2 flex -translate-x-1/2 items-center gap-1 rounded-full border border-border bg-card px-3 py-1 text-xs shadow-md hover:bg-accent">
            <ArrowDown className="size-3.5" /> Latest
          </button>
        )}
      </div>
      </OpenPaneCtx.Provider>
      </ViewCtx.Provider>
    </StoreCtx.Provider>
  );
}

const Row = memo(function Row({ id }: { id: string }) {
  const store = useContext(StoreCtx);
  const it = useItem(store, id);
  return <ItemView it={it} />;
});

/** Compact: one line for a run of agent steps; "show" opens the steps in place. */
function StepsRow({ row }: { row: Extract<TranscriptRow, { type: "steps" }> }) {
  const [open, toggle] = useOpen(row.key);
  return (
    <div className="py-0.5">
      <button type="button" onClick={toggle} aria-expanded={open} data-steps-toggle
        className="flex max-w-full items-center gap-1.5 rounded px-1 py-0.5 text-xs text-muted-foreground hover:bg-accent">
        <ChevronRight className={cn("size-3.5 shrink-0 transition-transform", open && "rotate-90")} />
        <span>{`${stepsLabel(row)} \u00b7 ${open ? "hide" : "show"}`}</span>
      </button>
      {open && <div className="mt-1 ml-[9px] space-y-1.5 border-l border-border pl-3">{row.ids.map((id) => <Row key={id} id={id} />)}</div>}
    </div>
  );
}

/**
 * The setup lines of the control plane as one line; it opens on click, and is open in verbose. A failed step turns
 * the check into a warning, names the count in the line, and keeps its message visible under the closed row.
 */
function SetupRow({ row }: { row: Extract<TranscriptRow, { type: "setup" }> }) {
  const store = useContext(StoreCtx);
  const view = useContext(ViewCtx);
  // The last line changes while the sandbox starts: follow the newest item of the group.
  useItem(store, row.ids.at(-1)!);
  const [open, toggle] = useOpen(row.key, view?.level === "verbose");
  return <SetupView ids={row.ids} store={store} open={open} onToggle={toggle} />;
}

/** The setup row without its hooks: the summary line, the line of a failed step, and the steps when open. */
export function SetupView({ ids, store, open, onToggle }: { ids: readonly string[]; store: SessionStore; open: boolean; onToggle: () => void }) {
  const steps = ids.map((id) => {
    const item = store.items.get(id);
    return { id, text: store.text(id), level: item?.kind === "notice" ? item.level : "info" as const };
  });
  const { label, last, tone, problem } = setupSummary(steps);
  return (
    <div className="py-0.5" data-setup-tone={tone}>
      <button type="button" onClick={onToggle} aria-expanded={open} data-setup-toggle
        className={cn("flex max-w-full items-center gap-1.5 rounded px-1 py-0.5 text-xs hover:bg-accent", tone === "ok" ? "text-muted-foreground" : "text-warn")}>
        {tone === "ok"
          ? <Check className="size-3.5 shrink-0 text-ok" aria-hidden="true" />
          : <TriangleAlert className="size-3.5 shrink-0 text-warn" aria-label="A setup step failed" />}
        <span className="shrink-0 font-medium">{label}</span>
        {!open && !problem && last && <span className="min-w-0 truncate opacity-70">{last}</span>}
        <ChevronRight className={cn("size-3.5 shrink-0 transition-transform", open && "rotate-90")} />
      </button>
      {!open && problem && <div data-setup-problem title={problem.text}
        className={cn("truncate pl-6 text-xs", problem.tone === "danger" ? "text-danger" : "text-warn")}>{problem.text}</div>}
      {open && <ul className="mt-1 ml-[9px] space-y-0.5 border-l border-border pl-3 font-mono text-[11.5px] text-muted-foreground">
        {steps.map((step) => <li key={step.id} data-setup-step={step.level} className={cn("flex items-start gap-1.5", step.level === "error" ? "text-danger" : step.level === "warn" && "text-warn")}>
          <StepLevelIcon level={step.level} />
          <span className="min-w-0 break-words">{step.text}</span>
        </li>)}
      </ul>}
    </div>
  );
}

function StepLevelIcon({ level }: { level: "info" | "warn" | "error" }) {
  if (level === "error") return <X className="mt-px size-3.5 shrink-0" aria-label="Failed" />;
  if (level === "warn") return <TriangleAlert className="mt-px size-3.5 shrink-0" aria-label="Warning" />;
  return <Check className="mt-px size-3.5 shrink-0 text-ok" aria-label="Done" />;
}

function ItemView({ it }: { it: Item }) {
  const store = useContext(StoreCtx);
  const view = useContext(ViewCtx);
  switch (it.kind) {
    case "user_message": {
      const text = view?.userText ? view.userText(it) : it.text;
      if (text === null) return null;
      return (
        <div className="flex justify-end py-1.5">
          <div className="max-w-[88%] rounded-2xl rounded-br-md bg-user px-3.5 py-2 text-[14px]"><Markdown text={text} streaming={false} /></div>
        </div>
      );
    }
    case "assistant_message": {
      const draft = store.isDraft(it.id);
      return <div className={cn("py-1.5 text-[14px]", draft && "draft-caret")}><Markdown text={store.text(it.id)} streaming={draft} /></div>;
    }
    case "reasoning": return <Reasoning id={it.id} />;
    case "tool_call": return <ToolCall item={it} />;
    case "subagent": return <Subagent item={it} />;
    case "todo": return <Todo item={it} />;
    case "background_job":
      return (
        <div className="flex items-center gap-2 rounded-md border border-dashed border-border px-2.5 py-1.5 text-xs text-muted-foreground">
          <StatusIcon status={it.status} />
          <Timer className="size-3.5 shrink-0" /> <span className="shrink-0 whitespace-nowrap font-medium text-foreground">Background job</span>
          <span className="min-w-0 truncate font-mono">{it.label}</span>
        </div>
      );
    case "compaction":
      return (
        <div className="flex items-center gap-3 py-2 text-[11px] text-muted-foreground">
          <div className="h-px flex-1 bg-border" />
          <Layers className="size-3.5" /> {it.status === "running" ? "Compacting the context…" : "Context compacted. Earlier items stay here, the agent sees a summary."}
          <div className="h-px flex-1 bg-border" />
        </div>
      );
    case "notice":
      return (
        <div className={cn("flex items-center gap-2 py-1 text-xs", it.level === "error" ? "text-destructive" : it.level === "warn" ? "text-warn" : "text-muted-foreground")} role="status">
          {it.level === "error" ? <CircleAlert className="size-3.5 shrink-0" /> : it.level === "warn" ? <TriangleAlert className="size-3.5 shrink-0" /> : <Info className="size-3.5 shrink-0" />}
          <span>{it.text}</span>
        </div>
      );
  }
}

/** Open or closed, kept by ID. `byDefault`: open unless the person closed it. */
function useOpen(id: string, byDefault = false) {
  const [open, setOpen] = useState(byDefault ? !closedSet.has(id) : openSet.has(id));
  const toggle = () => {
    if (open) { openSet.delete(id); closedSet.add(id); } else { openSet.add(id); closedSet.delete(id); }
    setOpen(!open);
  };
  return [open, toggle] as const;
}

function Reasoning({ id }: { id: string }) {
  const store = useContext(StoreCtx);
  useItem(store, id);
  const verbose = useContext(ViewCtx)?.level === "verbose";
  const [open, toggle] = useOpen(id, verbose);
  const text = store.text(id);
  const draft = store.isDraft(id);
  return (
    <div className="py-0.5">
      <button onClick={toggle} aria-expanded={open} className="flex max-w-full items-center gap-1.5 rounded px-1 py-0.5 text-xs text-muted-foreground hover:bg-accent">
        <ChevronRight className={cn("size-3.5 shrink-0 transition-transform", open && "rotate-90")} />
        <Brain className="size-3.5 shrink-0" />
        <span className="font-medium">{draft ? "Thinking…" : "Thought"}</span>
        {!open && <span className="min-w-0 truncate opacity-70">{text.split("\n").filter(Boolean).at(-1)}</span>}
      </button>
      {open && <div className="mt-1 ml-[9px] border-l-2 border-border pl-3 text-[13px] text-muted-foreground italic"><Markdown text={text} streaming={draft} /></div>}
    </div>
  );
}

function StatusIcon({ status }: { status: "running" | "completed" | "failed" | "canceled" }) {
  if (status === "running") return <Loader2 className="size-3.5 shrink-0 animate-spin text-warn" aria-label="Running" />;
  if (status === "failed") return <X className="size-3.5 shrink-0 text-danger" aria-label="Failed" />;
  if (status === "canceled") return <Ban className="size-3.5 shrink-0 text-muted-foreground" aria-label="Canceled" />;
  return <Check className="size-3.5 shrink-0 text-ok" aria-label="Completed" />;
}

function toolLabel(name: string, d: ToolDetail) {
  switch (d.type) {
    case "shell": return d.command;
    case "search": return d.query;
    case "fetch": return d.url;
    case "other": return d.title ?? name;
    default: return d.path;
  }
}
function diffStat(diff?: string) {
  if (!diff) return undefined;
  let add = 0, del = 0;
  for (const l of diff.split("\n")) {
    if (l.startsWith("+") && !l.startsWith("+++")) add++;
    else if (l.startsWith("-") && !l.startsWith("---")) del++;
  }
  return { add, del };
}

function ToolCall({ item, nested }: { item: Extract<Item, { kind: "tool_call" }>; nested?: boolean }) {
  const store = useContext(StoreCtx);
  const view = useContext(ViewCtx);
  const [open, toggle] = useOpen(item.id, view?.level === "verbose");
  const d = item.detail;
  const kids = store.children.get(item.id) ?? [];
  const sub = kids.map((k) => store.items.get(k)).find((x) => x?.kind === "subagent");
  // A tool call that started a subagent shows as the subagent.
  if (sub && sub.kind === "subagent") return <Subagent item={sub} tool={item} nested={nested} />;
  // A task of the app (a delegation) shows as its card.
  const task = view?.renderTask && view.isTask?.(item) ? view.renderTask(item) : null;
  if (task) return <>{task}</>;
  const stat = d.type === "edit" ? diffStat(d.diff) : undefined;
  const hasBody = d.type === "shell" || d.type === "edit" || d.type === "other" || d.type === "search" || d.type === "fetch" || !!item.error || kids.length > 0;
  const resultSummary = item.status === "completed" && d.type === "shell"
    ? d.output?.match(/(?:^|\n)\s*((?:[\d,]+\s+passed)|CI\s+(?:green|red|failed|pending))\s*$/i)?.[1]
    : item.status === "completed" && d.type === "other" && typeof d.output === "string" ? d.output.match(/^\s*(CI\s+(?:green|red|failed|pending))\s*$/i)?.[1] : undefined;
  const resultFailed = item.status === "failed" || /\b(?:red|failed)\b/i.test(resultSummary ?? "");
  const resultState: StatusState = item.status === "running" ? "running" : item.status === "canceled" ? "settled" : resultFailed ? "failed" : "done";
  const resultLabel = resultSummary ?? (item.status === "completed" ? "Done" : item.status === "canceled" ? "Canceled" : item.status === "failed" ? "Failed" : "Running");
  return (
    <div className={cn("min-w-0", nested && "ml-1")}>
      <button onClick={toggle} aria-expanded={open} disabled={!hasBody} data-tool-toggle
        className="flex h-7 w-full min-w-0 items-center gap-3 text-left text-[13px] hover:bg-accent disabled:cursor-default disabled:hover:bg-transparent">
        <span className="w-[72px] shrink-0 truncate text-xs text-faint">{item.name}</span>
        <span className={cn("min-w-0 flex-1 truncate", d.type === "shell" && "font-mono")}>{toolLabel(item.name, d)}</span>
        {stat && <span className="shrink-0 font-mono text-[11px]"><span className="text-ok">+{stat.add}</span> <span className="text-danger">−{stat.del}</span></span>}
        <Status state={resultState} label={resultLabel} />
        {hasBody && <ChevronRight className={cn("size-3.5 shrink-0 text-faint transition-transform", open && "rotate-90")} />}
      </button>
      {item.status === "running" && d.type === "shell" && !open && d.output && (
        <pre className="max-h-[4.5em] overflow-hidden border-t border-border px-2.5 py-1 font-mono text-[11px] leading-[1.5em] whitespace-pre-wrap text-muted-foreground">{d.output.split("\n").slice(-3).join("\n")}</pre>
      )}
      {open && <div className="border-t border-border" data-tool-body><ToolBody item={item} kids={kids} /></div>}
    </div>
  );
}

function ToolBody({ item, kids }: { item: Extract<Item, { kind: "tool_call" }>; kids: string[] }) {
  const d = item.detail;
  const { resolved } = useTheme();
  return (
    <div className="space-y-2 p-2">
      {item.error && <div className="rounded bg-danger-bg px-2 py-1 text-xs text-danger">{item.error}</div>}
      {d.type === "shell" && (
        <div className="overflow-hidden rounded border border-border bg-code">
          <div className="flex items-center gap-2 border-b border-border px-2 py-1 font-mono text-[11px] text-muted-foreground">
            <span className="truncate">{d.cwd ?? ""} $ {d.command}</span>
            {d.exitCode !== undefined && <span className={cn("ml-auto shrink-0", d.exitCode === 0 ? "text-ok" : "text-danger")}>exit {d.exitCode}</span>}
          </div>
          <pre className="scrollbar-thin max-h-80 overflow-auto px-2 py-1.5 font-mono text-[11.5px] leading-[1.45]">{d.output || (item.status === "running" ? "…" : "(no output)")}</pre>
        </div>
      )}
      {d.type === "edit" && d.diff && (
        <div className="overflow-hidden rounded border border-border text-[12px]">
          <Suspense fallback={<pre className="overflow-auto p-2 font-mono text-[11px]">{d.diff}</pre>}>
            <PatchDiff patch={d.diff} options={{ diffStyle: "unified", themeType: resolved, theme: { light: "github-light", dark: "github-dark" }, overflow: "wrap" }} />
          </Suspense>
        </div>
      )}
      {d.type === "search" && <div className="px-1 text-xs text-muted-foreground">{d.resultCount ?? 0} matches for <code className="font-mono">{d.query}</code>. The full list loads on demand (mock).</div>}
      {d.type === "fetch" && <a href={d.url} target="_blank" rel="noreferrer" className="block truncate px-1 text-xs text-info underline">{d.url}</a>}
      {d.type === "other" && (
        <pre className="scrollbar-thin max-h-80 overflow-auto rounded border border-border bg-code p-2 font-mono text-[11.5px]">{JSON.stringify({ input: d.input, output: d.output }, null, 2)}</pre>
      )}
      {kids.length > 0 && <div className="space-y-1.5">{kids.map((k) => <Child key={k} id={k} />)}</div>}
    </div>
  );
}

function Child({ id }: { id: string }) {
  const store = useContext(StoreCtx);
  const it = useItem(store, id);
  if (it.kind === "tool_call") return <ToolCall item={it} nested />;
  return <ItemView it={it} />;
}

function Subagent({ item, tool, nested }: { item: Extract<Item, { kind: "subagent" }>; tool?: Extract<Item, { kind: "tool_call" }>; nested?: boolean }) {
  const store = useContext(StoreCtx);
  useItem(store, item.id);
  const [open, toggle] = useOpen(item.id, useContext(ViewCtx)?.level === "verbose");
  const kids = store.children.get(item.id) ?? [];
  const calls = kids.filter((k) => store.items.get(k)?.kind === "tool_call").length;
  const prompt = tool?.detail.type === "other" ? (tool.detail.input as { prompt?: string } | undefined)?.prompt : undefined;
  return (
    <div className={cn("rounded-md border border-violet/30 bg-card", nested && "ml-1")}>
      <button onClick={toggle} aria-expanded={open} data-tool-toggle className="flex w-full min-w-0 items-center gap-2 px-2.5 py-1.5 text-left text-xs hover:bg-accent">
        <StatusIcon status={item.status} />
        <Bot className="size-3.5 shrink-0 text-violet" />
        <span className="shrink-0 font-semibold">Subagent{item.agent ? ` · ${item.agent}` : ""}</span>
        <span className="min-w-0 flex-1 truncate text-muted-foreground">{item.title}</span>
        <span className="shrink-0 text-[11px] text-muted-foreground">{calls} calls</span>
        <ChevronRight className={cn("size-3.5 shrink-0 text-muted-foreground transition-transform", open && "rotate-90")} />
      </button>
      {open && (
        <div className="space-y-1.5 border-t border-border p-2 pl-3" data-tool-body>
          {prompt && <div className="rounded bg-muted px-2 py-1 text-xs text-muted-foreground"><span className="font-medium text-foreground">Prompt: </span>{prompt}</div>}
          <div className="space-y-1.5 border-l-2 border-violet/30 pl-2.5">
            {kids.map((k) => <Child key={k} id={k} />)}
          </div>
        </div>
      )}
    </div>
  );
}

function Todo({ item }: { item: Extract<Item, { kind: "todo" }> }) {
  const openPane = useContext(OpenPaneCtx);
  const done = item.entries.filter((e) => e.status === "completed").length;
  // With a side panel the list is there; the transcript has one line that opens it.
  if (openPane && !item.parentItemId) {
    return (
      <button type="button" onClick={() => openPane("todos")} title="Open the to-do list"
        className="flex w-full items-center gap-2 rounded-xl bg-card px-3 py-2 text-left text-xs shadow-xs ring-1 ring-border/40 hover:bg-accent">
        <ListTodo className="size-3.5 shrink-0 text-muted-foreground" />
        <span className="font-medium">Updated the todo list</span>
        <span className="text-muted-foreground">· {done}/{item.entries.length} done</span>
        <ChevronRight className="ml-auto size-3.5 shrink-0 text-muted-foreground" />
      </button>
    );
  }
  return (
    <div className="rounded-xl bg-card px-3 py-2 shadow-xs ring-1 ring-border/40">
      <div className="mb-1.5 flex items-center gap-2 text-xs font-medium">
        <ListTodo className="size-3.5 text-muted-foreground" /> To-do
        <span className="text-muted-foreground">{done}/{item.entries.length}</span>
        <div className="ml-auto h-1 w-20 overflow-hidden rounded bg-muted"><div className="h-full bg-ok" style={{ width: `${(done / Math.max(1, item.entries.length)) * 100}%` }} /></div>
      </div>
      <ul className="space-y-0.5">
        {item.entries.map((e, i) => (
          <li key={i} className={cn("flex items-start gap-2 text-[13px]", e.status === "completed" && "text-muted-foreground line-through", e.status === "in_progress" && "font-medium")}>
            {e.status === "completed" ? <CircleCheck className="mt-0.5 size-3.5 shrink-0 text-ok" /> : e.status === "in_progress" ? <CircleDot className="mt-0.5 size-3.5 shrink-0 text-warn" /> : <Circle className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />}
            <span>{e.text}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
