import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  boardFlyoutInset, clampPaneWidth, LIST_MIN_WIDTH, PAGE_WIDTHS, PANE_DEFAULT_WIDTH, PANE_KEY_STEP, PANE_MIN_WIDTH, PANEL_COLUMN_MIN, pageLayout, pageWidth,
  paneWidthAfterDrag, paneWidthAfterKey, projectChromeWidth, projectTabWidth, readPaneWidth, sidePanelMode, SIDE_PANEL_WIDTH, SPLIT_PANE_MIN, writePaneWidth,
} from "../src/layout-model.ts";

const tokens = readFileSync(join(import.meta.dir, "../../../packages/ui-session/src/tokens.css"), "utf8");
const rem = (name: string): number => {
  const match = new RegExp(`--${name}:\\s*([\\d.]+)rem`).exec(tokens);
  if (!match) throw new Error(`tokens.css has no --${name}`);
  return Number(match[1]) * 16;
};

test("the CSS tokens and the layout model give the same widths and breakpoints", () => {
  expect(rem("container-reading")).toBe(PAGE_WIDTHS.reading);
  expect(rem("container-list")).toBe(PAGE_WIDTHS.list);
  expect(rem("container-wide")).toBe(PAGE_WIDTHS.wide);
  expect(rem("breakpoint-panel")).toBe(PANEL_COLUMN_MIN);
  expect(rem("breakpoint-split")).toBe(SPLIT_PANE_MIN);
});

test("each page has its width", () => {
  for (const page of ["home", "new-thread", "thread", "item", "session", "settings"] as const) expect(pageWidth(page)).toBe("reading");
  for (const page of ["threads", "projects"] as const) expect(pageWidth(page)).toBe("list");
  expect(pageLayout("inbox")).toBe("tool");
  expect(pageLayout("threads")).toBe("list");
  expect(pageLayout("thread")).toBe("reading");
  expect(projectTabWidth("overview", "board")).toBe("wide");
  expect(projectTabWidth("work", "board")).toBe("wide");
  expect(projectTabWidth("work", "list")).toBe("list");
  expect(projectTabWidth("work", "simple")).toBe("list");
  expect(projectTabWidth("threads", "board")).toBe("list");
  expect(projectTabWidth("settings", "list")).toBe("reading");
});

test("a project's header and tab row keep one width on all its tabs: the widest of its tabs", () => {
  const all = ["overview", "threads", "work", "settings"] as const;
  for (const work of ["threads", "simple", "list", "board"] as const) {
    const chrome = projectChromeWidth(all, work);
    // The same answer whichever tab is open: the function does not take the active tab.
    expect(chrome).toBe("wide");
    for (const tab of all) expect(PAGE_WIDTHS[projectTabWidth(tab, work)]).toBeLessThanOrEqual(PAGE_WIDTHS[chrome]);
  }
  // A project that tracks work in threads only has no Work tab; the Overview still makes it wide.
  expect(projectChromeWidth(["overview", "threads", "settings"], "threads")).toBe("wide");
  expect(projectChromeWidth(["threads", "settings"], "list")).toBe("list");
  expect(projectChromeWidth(["settings"], "list")).toBe("reading");
});

test("a side panel covers the page below 1440 px, is a column from 1440 px and a pane from 1920 px", () => {
  expect(sidePanelMode(1280)).toBe("overlay");
  expect(sidePanelMode(PANEL_COLUMN_MIN - 1)).toBe("overlay");
  expect(sidePanelMode(PANEL_COLUMN_MIN)).toBe("column");
  expect(sidePanelMode(SPLIT_PANE_MIN - 1)).toBe("column");
  expect(sidePanelMode(SPLIT_PANE_MIN)).toBe("pane");
  expect(sidePanelMode(2560)).toBe("pane");
});

test("the pane keeps its least width and leaves the list its least width", () => {
  expect(clampPaneWidth(640, 2272)).toBe(640);
  expect(clampPaneWidth(100, 2272)).toBe(PANE_MIN_WIDTH);
  expect(clampPaneWidth(5000, 2272)).toBe(2272 - LIST_MIN_WIDTH);
  // A narrow area: the pane's least width wins over the list's.
  expect(clampPaneWidth(700, 800)).toBe(PANE_MIN_WIDTH);
  expect(clampPaneWidth(Number.NaN, 2272)).toBe(PANE_DEFAULT_WIDTH);
  expect(clampPaneWidth(640.6, 2272)).toBe(641);
});

test("a drag of the divider to the left makes the pane wider", () => {
  expect(paneWidthAfterDrag(640, 1000, 900, 2272)).toBe(740);
  expect(paneWidthAfterDrag(640, 1000, 1100, 2272)).toBe(540);
  expect(paneWidthAfterDrag(640, 1800, 0, 2272)).toBe(2272 - LIST_MIN_WIDTH);
});

test("the arrow keys, Home and End move the divider", () => {
  expect(paneWidthAfterKey(640, "ArrowLeft", 2272)).toBe(640 + PANE_KEY_STEP);
  expect(paneWidthAfterKey(640, "ArrowRight", 2272)).toBe(640 - PANE_KEY_STEP);
  expect(paneWidthAfterKey(640, "Home", 2272)).toBe(PANE_MIN_WIDTH);
  expect(paneWidthAfterKey(640, "End", 2272)).toBe(2272 - LIST_MIN_WIDTH);
  expect(paneWidthAfterKey(640, "Enter", 2272)).toBeNull();
});

test("the pane width is kept per person", () => {
  const values = new Map<string, string>();
  const storage = { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => void values.set(key, value) };
  expect(readPaneWidth(storage, "alice")).toBe(PANE_DEFAULT_WIDTH);
  writePaneWidth(storage, "alice", 720.4);
  expect(readPaneWidth(storage, "alice")).toBe(720);
  expect(readPaneWidth(storage, "bob")).toBe(PANE_DEFAULT_WIDTH);
  values.set("orchestra.paneWidth.bob", "wide");
  expect(readPaneWidth(storage, "bob")).toBe(PANE_DEFAULT_WIDTH);
  const broken = { getItem: () => { throw new Error("disabled"); }, setItem: () => { throw new Error("disabled"); } };
  expect(readPaneWidth(broken, "alice")).toBe(PANE_DEFAULT_WIDTH);
  expect(() => writePaneWidth(broken, "alice", 500)).not.toThrow();
  expect(readPaneWidth(null, "alice")).toBe(PANE_DEFAULT_WIDTH);
});

test("the board keeps room for an open flyout only where the flyout covers it", () => {
  expect(boardFlyoutInset(sidePanelMode(1280), true)).toBe(SIDE_PANEL_WIDTH);
  expect(boardFlyoutInset(sidePanelMode(1280), false)).toBe(0);
  expect(boardFlyoutInset(sidePanelMode(1440), true)).toBe(0);
  expect(boardFlyoutInset(sidePanelMode(2560), true)).toBe(0);
});
