// Focus marks: the focusRings preference, one shared rule in tokens.css (no focus rings of a component's own), and the
// contrast of a focused text field box against its unfocused border. Deterministic: files and numbers only.
import { expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { PREFERENCE_DEFAULTS, PREFERENCE_KEYS, resolvePreferences, SetPreferencesBody, validPreferences } from "@orchestra/orchestra-contract";
import { focusRingsOf, preferenceText } from "../src/preferences-model.ts";

const root = join(import.meta.dir, "../../..");
const tokens = readFileSync(join(root, "packages/ui-session/src/tokens.css"), "utf8");

test("focusRings is a preference: subtle by default, strong on request, nothing else", () => {
  expect(PREFERENCE_KEYS).toContain("focusRings");
  expect(PREFERENCE_DEFAULTS.focusRings).toBe("subtle");
  expect(SetPreferencesBody.safeParse({ values: { focusRings: "strong" } }).success).toBe(true);
  expect(SetPreferencesBody.safeParse({ values: { focusRings: null } }).success).toBe(true);
  expect(SetPreferencesBody.safeParse({ values: { focusRings: "loud" } }).success).toBe(false);
  expect(validPreferences({ focusRings: "loud", density: "compact" })).toEqual({ density: "compact" });
  expect(resolvePreferences({ defaults: { focusRings: "strong" }, projects: {} }).focusRings).toBe("strong");
  expect(preferenceText("focusRings", "strong")).toBe("Strong");
});

test("the document root follows the person's default focus rings, never a project value", () => {
  expect(focusRingsOf({ defaults: {} })).toBe("subtle");
  expect(focusRingsOf({ defaults: { focusRings: "strong" } })).toBe("strong");
  expect(focusRingsOf({ defaults: { focusRings: "subtle" } })).toBe("subtle");
  expect(focusRingsOf({ defaults: {}, projects: { p1: { focusRings: "strong" } } } as never)).toBe("subtle");
});

/** The .tsx files of the web app and the shared components; the canvas frame draws its own page in an iframe. */
function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === "node_modules" || name === "frame" ? [] : sources(path);
    return path.endsWith(".tsx") ? [path] : [];
  });
}

test("components add no focus rings or outline overrides of their own: tokens.css has the one rule", () => {
  const adHoc = /\bfocus(-visible|-within)?:(ring|outline-2|outline-ring|border-ring)\b|\bfocus:outline-none\b/;
  const files = [...sources(join(root, "apps/orchestra-web/src")), ...sources(join(root, "packages/ui-session/src"))];
  expect(files.length).toBeGreaterThan(20);
  const found = files.flatMap((file) => readFileSync(file, "utf8").split("\n")
    .map((line, index) => adHoc.test(line) ? `${relative(root, file)}:${index + 1}` : null)
    .filter((hit): hit is string => hit !== null));
  expect(found).toEqual([]);
  expect(tokens).toContain("@utility field-focus");
  expect(tokens).toContain('[data-focus-rings="strong"] :focus-visible');
});

/** The relative luminance of an oklch color (CSS Color 4: oklab to linear sRGB, clipped). */
function luminance(l: number, c: number, h: number): number {
  const a = c * Math.cos((h * Math.PI) / 180);
  const b = c * Math.sin((h * Math.PI) / 180);
  const L = (l + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const M = (l - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const S = (l - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const clip = (value: number) => Math.min(1, Math.max(0, value));
  const red = clip(4.0767416621 * L - 3.3077115913 * M + 0.2309699292 * S);
  const green = clip(-1.2684380046 * L + 2.6097574011 * M - 0.3413193965 * S);
  const blue = clip(-0.0041960863 * L - 0.7034186147 * M + 1.707614701 * S);
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
}

function token(block: "light" | "dark", name: string): [number, number, number] {
  const body = block === "light" ? /:root \{([^}]*)\}/.exec(tokens)![1] : /\.dark \{([^}]*)\}/.exec(tokens)![1];
  const match = new RegExp(`--${name}:\\s*oklch\\(([\\d.]+) ([\\d.]+) ([\\d.]+)\\)`).exec(body);
  if (!match) throw new Error(`tokens.css (${block}) has no oklch --${name}`);
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

function contrast(one: [number, number, number], two: [number, number, number]): number {
  const [high, low] = [luminance(...one), luminance(...two)].sort((x, y) => y - x);
  return (high + 0.05) / (low + 0.05);
}

test("a focused text field box changes its border by at least 3:1 (WCAG 2.2 focus appearance), in both modes", () => {
  for (const mode of ["light", "dark"] as const) {
    expect(contrast(token(mode, "field-focus"), token(mode, "input"))).toBeGreaterThanOrEqual(3);
    expect(contrast(token(mode, "field-focus"), token(mode, "border"))).toBeGreaterThanOrEqual(3);
    // The rings: against the page background.
    expect(contrast(token(mode, "ring"), token(mode, "background"))).toBeGreaterThanOrEqual(3);
    expect(contrast(token(mode, "focus-strong"), token(mode, "background"))).toBeGreaterThanOrEqual(4.5);
  }
});
