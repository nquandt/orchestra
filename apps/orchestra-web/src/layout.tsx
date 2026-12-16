// The shared layout parts (docs/architecture.md, "Layout"): the page column in one of three widths, the page header
// that lines up with it, and the side panel that takes its own column. The rules are in layout-model.ts.
import { createContext, useCallback, useContext, useEffect, useRef, useState, useSyncExternalStore, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { PageHeader as HeaderBar } from "@orchestra/ui-session/components/settings-page.tsx";
import { cn } from "@orchestra/ui-session/lib/utils.ts";
import {
  clampPaneWidth, PANE_MIN_WIDTH, paneWidthAfterDrag, paneWidthAfterKey, readPaneWidth,
  sidePanelMode, writePaneWidth, type PageWidth, type SidePanelMode,
} from "./layout-model.ts";

/** The class of each page width (the tokens of tokens.css). Static strings, so Tailwind finds them. */
export const WIDTH_CLASS: Record<PageWidth, string> = {
  reading: "max-w-reading",
  list: "max-w-list",
  wide: "max-w-wide",
};

/** The centred column of a page: the side padding of every page, and the width of its kind. */
export function PageColumn({ width, className, children }: { width: PageWidth; className?: string; children: ReactNode }) {
  return (
    <div className="w-full px-4 sm:px-6">
      <div className={cn("mx-auto w-full", WIDTH_CLASS[width], className)}>{children}</div>
    </div>
  );
}

/** A no-copy first-load placeholder for the project tabs; cached query data bypasses it. */
export function QuietProjectSkeleton({ kind }: { kind: "overview" | "work" }) {
  return (
    <div aria-hidden="true" className="-mx-4 -mt-6 flex min-w-0 flex-col sm:-mx-6">
      {kind === "overview" ? <>
        <div className="flex h-11 shrink-0 items-center border-b border-border px-4 sm:px-6">
          <div className="h-4 w-36 rounded bg-muted" />
        </div>
        <div className="flex flex-col gap-8 px-4 pt-8 sm:px-6">
          <div className="h-10 w-full rounded-md bg-muted" />
          <div className="grid gap-12 md:grid-cols-2">
            <div className="h-28 rounded-md bg-muted" />
            <div className="h-28 rounded-md bg-muted" />
          </div>
        </div>
      </> : <>
        <div className="flex h-11 shrink-0 items-center border-b border-border px-3 sm:px-4">
          <div className="h-4 w-36 rounded bg-muted" />
        </div>
        <div className="flex gap-4 px-6 py-4">
          <div className="h-3 w-[216px] shrink-0 rounded bg-muted" />
          <div className="h-3 w-[216px] shrink-0 rounded bg-muted" />
          <div className="h-3 w-[216px] shrink-0 rounded bg-muted" />
        </div>
      </>}
    </div>
  );
}

/**
 * The label of a tab or a segmented switch whose weight goes up when it is selected: it keeps the width of its bold
 * form at all times, so selecting it does not move the labels after it (the label-stable utility of tokens.css).
 */
export function StableLabel({ text }: { text: string }) {
  return <span className="label-stable" data-text={text}>{text}</span>;
}

/** The page header: its title and actions line up with the page column of the same width. */
export function PageHeader({ width, title, leading, meta, ...props }: {
  width: PageWidth;
  title: ReactNode;
  leading?: ReactNode;
  meta?: ReactNode;
  sub?: ReactNode;
  back?: ReactNode;
  actions?: ReactNode;
  className?: string;
}) {
  const headerTitle = leading || meta ? (
    <span className="flex min-w-0 items-center gap-2 text-[13px] leading-5 font-medium tracking-normal">
      {leading}
      <span className="min-w-0 truncate">{title}</span>
      {meta}
    </span>
  ) : title;
  return <HeaderBar {...props} title={headerTitle} innerClassName={cn("mx-auto", WIDTH_CLASS[width])} />;
}

function subscribeResize(changed: () => void) {
  window.addEventListener("resize", changed);
  return () => window.removeEventListener("resize", changed);
}

/** The side panel mode of the viewport now (overlay, column or pane). */
export function useSidePanelMode(): SidePanelMode {
  return useSyncExternalStore(subscribeResize, () => sidePanelMode(window.innerWidth));
}

/** Where the shell puts side panels: a box next to the page, in the main area of the app. */
export const SidePanelSlot = createContext<HTMLElement | null>(null);

/**
 * A side panel (the work item flyout). Below PANEL_COLUMN_MIN it covers the right side of the page; from there it is
 * a column of its own next to the page, which re-centres the page in the space that is left; from SPLIT_PANE_MIN it is a
 * second pane with a divider that the person drags (the width is kept per person).
 */
export function SidePanel({ label, personId, fill = false, topOffset = 0, children }: {
  label: string;
  personId: string;
  /** The content fills the panel and scrolls itself (a thread: its transcript and composer); else the panel scrolls. */
  fill?: boolean;
  /** Keep a page-level panel below shared chrome when it shares the page's viewport. */
  topOffset?: number;
  children: ReactNode;
}) {
  const slot = useContext(SidePanelSlot);
  const mode = useSidePanelMode();
  const [width, setWidth] = useState(() => readPaneWidth(typeof window === "undefined" ? null : window.localStorage, personId));
  const [available, setAvailable] = useState(0);
  const drag = useRef<{ startX: number; startWidth: number } | null>(null);
  // The width of the main area: the pane leaves the page at least its least width.
  useEffect(() => {
    const main = slot?.parentElement;
    if (!main) return;
    const measure = () => setAvailable(main.getBoundingClientRect().width);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(main);
    return () => observer.disconnect();
  }, [slot]);
  const paneWidth = available > 0 ? clampPaneWidth(width, available) : width;
  const save = useCallback((next: number) => {
    setWidth(next);
    writePaneWidth(window.localStorage, personId, next);
  }, [personId]);
  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { startX: event.clientX, startWidth: paneWidth };
  };
  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    if (!drag.current) return;
    setWidth(paneWidthAfterDrag(drag.current.startWidth, drag.current.startX, event.clientX, available));
  };
  const onPointerUp = (event: PointerEvent<HTMLDivElement>) => {
    if (!drag.current) return;
    drag.current = null;
    event.currentTarget.releasePointerCapture(event.pointerId);
    save(paneWidth);
  };
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const next = paneWidthAfterKey(paneWidth, event.key, available);
    if (next === null) return;
    event.preventDefault();
    save(next);
  };
  // `topOffset` is measured from the window; the panel frame adds an 8 px margin and 1 px border.
  const localTopOffset = Math.max(0, topOffset - 9);
  const panel = (
    <aside aria-label={label} data-side-panel={mode} style={mode === "pane"
      ? { width: paneWidth, ...(topOffset > 0 ? { top: localTopOffset, height: `calc(100% - ${localTopOffset}px)` } : {}) }
      : mode === "column" && topOffset > 0 ? { top: localTopOffset, height: `calc(100% - ${localTopOffset}px)` } : undefined}
      className="absolute inset-y-0 right-0 z-20 flex w-[min(440px,100%)] flex-col border-l border-border bg-background shadow-2xl panel:relative panel:z-auto panel:w-[440px] panel:shrink-0 panel:shadow-none">
      {mode === "pane" && <div role="separator" aria-orientation="vertical" aria-label="Resize the pane" tabIndex={0}
        aria-valuenow={paneWidth} aria-valuemin={PANE_MIN_WIDTH} aria-valuemax={Math.max(PANE_MIN_WIDTH, Math.round(available))}
        title="Drag to resize (arrow keys too)"
        onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={onPointerUp} onKeyDown={onKeyDown}
        className="absolute inset-y-0 -left-1 z-10 w-2 cursor-col-resize touch-none hover:bg-ring/30 focus-visible:bg-ring/40 focus-visible:outline-none" />}
      <div className={fill ? "flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden" : "scrollbar-thin gutter-stable flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain"}>{children}</div>
    </aside>
  );
  return slot ? createPortal(panel, slot) : panel;
}
