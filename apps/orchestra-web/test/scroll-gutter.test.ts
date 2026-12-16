// A static check of docs/architecture.md, "Layout": a scroll box that holds page content keeps room for its scroll bar
// (gutter-stable or gutter-stable-both), so the page does not move sideways when the bar comes and goes; and the
// project tabs keep their bold width, so the tab row does not move when the selected tab changes.
import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";

const root = join(import.meta.dir, "../../..");

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sources(path);
    return entry.name.endsWith(".tsx") ? [path] : [];
  });
}

const files = [...sources(join(root, "apps/orchestra-web/src")), ...sources(join(root, "packages/ui-session/src/components"))];

test("every vertical scroll box of page content reserves its scroll bar gutter", () => {
  const missing: string[] = [];
  let checked = 0;
  for (const file of files) {
    readFileSync(file, "utf8").split("\n").forEach((line, index) => {
      // Vertical scroll boxes only; a box with a max height (a popup) or a code block is not page content.
      if (!/\boverflow-(y-)?auto\b/.test(line) || /\bmax-h-|<pre\b/.test(line)) return;
      checked += 1;
      if (!/\bgutter-stable(-both)?\b/.test(line)) missing.push(`${relative(root, file)}:${index + 1}`);
    });
  }
  expect(checked).toBeGreaterThan(10);
  expect(missing).toEqual([]);
});

test("the gutter and stable-label utilities exist in the shared tokens", () => {
  const tokens = readFileSync(join(root, "packages/ui-session/src/tokens.css"), "utf8");
  expect(tokens).toMatch(/@utility gutter-stable \{ scrollbar-gutter: stable; \}/);
  expect(tokens).toMatch(/@utility gutter-stable-both \{ scrollbar-gutter: stable both-edges; \}/);
  expect(tokens).toMatch(/@utility label-stable \{/);
});

test("the project header and tab row take the chrome width, and the tab labels keep their bold width", () => {
  const pages = readFileSync(join(root, "apps/orchestra-web/src/pages.tsx"), "utf8");
  expect(pages).toContain("<PageHeader width={chrome} title={p.name}");
  expect(pages).toContain("WIDTH_CLASS[chrome]");
  expect(pages).toContain("<StableLabel text={projectTab.label} />");
});
