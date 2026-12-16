// The layout rules of the web app (docs/architecture.md, "Layout"): page widths, breakpoints, side panels and the
// second pane. The CSS tokens are in packages/ui-session/src/tokens.css; test/layout-model.test.ts checks that both
// give the same pixels.

/** The three page widths, in px: the most that the content column of a page takes. */
export const PAGE_WIDTHS = { reading: 760, list: 1120, wide: 1600 } as const;
export type PageWidth = keyof typeof PAGE_WIDTHS;

/** The width of each page (a route's `page`, and for a project its tab and work layout). */
export type LayoutPage = "home" | "new-thread" | "inbox" | "threads" | "thread" | "item" | "session" | "settings" | "projects";
/** A tool page has no page column: its panes fill the main area (the Inbox). */
export type ToolPage = "inbox";
export type PageLayout = PageWidth | "tool";

export function pageWidth(page: Exclude<LayoutPage, ToolPage>): PageWidth {
  return page === "threads" || page === "projects" ? "list" : "reading";
}

/** The layout of a page: one of the three widths, or "tool" (full-bleed panes). */
export function pageLayout(page: LayoutPage): PageLayout {
  return page === "inbox" ? "tool" : pageWidth(page);
}

/** The list pane of a tool page, in px, next to the sidebar; the preview pane takes the rest. */
export const TOOL_LIST_WIDTH = 400;

export type ProjectTab = "overview" | "threads" | "work" | "settings";
export type WorkLayoutKind = "threads" | "simple" | "list" | "board";

/** Overview and the Work board are wide; Threads and the Work list (or simple issues) are lists; Settings is reading. */
export function projectTabWidth(tab: ProjectTab, work: WorkLayoutKind): PageWidth {
  if (tab === "overview") return "wide";
  if (tab === "work") return work === "board" ? "wide" : "list";
  // Settings have a section nav and a label column (v4.4: a 1000 px box), so the reading width is too narrow.
  if (tab === "settings") return "list";
  return "list";
}

/**
 * The width of a project's chrome (its header and its tab row): the widest width of its tabs, the same on every tab,
 * so the title and the tabs do not move when the person switches tabs. The content of a tab keeps its own width,
 * centred on the same axis.
 */
export function projectChromeWidth(tabs: readonly ProjectTab[], work: WorkLayoutKind): PageWidth {
  let widest: PageWidth = "reading";
  for (const tab of tabs) {
    const width = projectTabWidth(tab, work);
    if (PAGE_WIDTHS[width] > PAGE_WIDTHS[widest]) widest = width;
  }
  return widest;
}

/** From this viewport width a side panel is a column of its own; below it the panel may cover the content. */
export const PANEL_COLUMN_MIN = 1440;
/** From this viewport width an item opened from a list may sit as a second pane, with a draggable divider. */
export const SPLIT_PANE_MIN = 1920;

/** The spacing scale, in px (Tailwind steps 1, 2, 3, 4, 6, 8 and 12). */
export const SPACING = [4, 8, 12, 16, 24, 32, 48] as const;

/** The side panel between the two breakpoints, and over the content below them. */
export const SIDE_PANEL_WIDTH = 440;
/** The second pane: its first width, its least width and the least width that the list next to it keeps. */
export const PANE_DEFAULT_WIDTH = 640;
export const PANE_MIN_WIDTH = 400;
export const LIST_MIN_WIDTH = 520;
/** One arrow key on the divider moves it this far. */
export const PANE_KEY_STEP = 32;

export type SidePanelMode = "overlay" | "column" | "pane";

/** How a side panel shows at a viewport width: over the content, as a column, or as a pane with a divider. */
export function sidePanelMode(viewportWidth: number): SidePanelMode {
  if (viewportWidth >= SPLIT_PANE_MIN) return "pane";
  if (viewportWidth >= PANEL_COLUMN_MIN) return "column";
  return "overlay";
}

/**
 * The room that the Work board keeps free at its right end, in px: below PANEL_COLUMN_MIN an open flyout covers the
 * right side of the page, so the board scrolls sideways in its own box and its last column can come out from under the
 * flyout. As a column or a pane the flyout covers nothing: no room.
 */
export function boardFlyoutInset(mode: SidePanelMode, flyoutOpen: boolean): number {
  return flyoutOpen && mode === "overlay" ? SIDE_PANEL_WIDTH : 0;
}

/**
 * The width of the second pane: at least PANE_MIN_WIDTH, and it leaves the list at least LIST_MIN_WIDTH of the space
 * (`available` is the width of the list and the pane together). A width that is not a number is the default.
 */
export function clampPaneWidth(width: number, available: number): number {
  const wanted = Number.isFinite(width) ? Math.round(width) : PANE_DEFAULT_WIDTH;
  const most = Math.max(PANE_MIN_WIDTH, available - LIST_MIN_WIDTH);
  return Math.min(Math.max(wanted, PANE_MIN_WIDTH), most);
}

/** The pane is on the right: a drag of the divider to the left makes it wider. */
export function paneWidthAfterDrag(startWidth: number, startX: number, x: number, available: number): number {
  return clampPaneWidth(startWidth + (startX - x), available);
}

/** The arrow keys on the divider: Left makes the pane wider, Right narrower; Home and End go to the limits. */
export function paneWidthAfterKey(width: number, key: string, available: number): number | null {
  if (key === "ArrowLeft") return clampPaneWidth(width + PANE_KEY_STEP, available);
  if (key === "ArrowRight") return clampPaneWidth(width - PANE_KEY_STEP, available);
  if (key === "Home") return clampPaneWidth(PANE_MIN_WIDTH, available);
  if (key === "End") return clampPaneWidth(Number.MAX_SAFE_INTEGER, available);
  return null;
}

const PANE_WIDTH_PREFIX = "orchestra.paneWidth.";

interface WidthStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

/** The pane width that a person set (kept per person in localStorage), else the default. */
export function readPaneWidth(storage: WidthStorage | null | undefined, personId: string): number {
  try {
    const value = Number(storage?.getItem(`${PANE_WIDTH_PREFIX}${personId}`) ?? "");
    return value > 0 && Number.isFinite(value) ? Math.round(value) : PANE_DEFAULT_WIDTH;
  } catch {
    return PANE_DEFAULT_WIDTH;
  }
}

export function writePaneWidth(storage: WidthStorage | null | undefined, personId: string, width: number): void {
  try { storage?.setItem(`${PANE_WIDTH_PREFIX}${personId}`, String(Math.round(width))); }
  catch { /* Storage can be disabled. */ }
}
