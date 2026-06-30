/**
 * Output formatter.
 *
 * - Non-TTY (piped): always JSON
 * - TTY: human-friendly table/plain
 * - --format flag overrides auto-detection
 */

import type { PrintOpts } from "../types.ts";

const isTTY = process.stdout.isTTY;

/** Render a cell value: primitives as-is, objects/arrays as compact JSON. */
function cell(val: unknown): string {
  if (val === null || val === undefined) return "";
  if (typeof val === "object") {
    try {
      return JSON.stringify(val);
    } catch {
      return String(val);
    }
  }
  return String(val);
}

/** Print data (object, array, or string) to stdout in the chosen format. */
export function print(data: unknown, opts: PrintOpts = {}): void {
  const format = opts.format || (isTTY ? "table" : "json");

  if (format === "json") {
    console.log(JSON.stringify(data, null, 2));
    return;
  }

  if (format === "plain") {
    if (typeof data === "string") {
      console.log(data);
    } else {
      console.log(JSON.stringify(data, null, 2));
    }
    return;
  }

  // table format
  if (Array.isArray(data)) {
    if (data.length === 0) {
      console.log("(no results)");
      return;
    }
    const columns = opts.columns || Object.keys(data[0]);
    const headers = opts.headers || {};
    const headerRow = columns.map((c) => headers[c] || c.toUpperCase());

    // Compute column widths
    const widths = columns.map((c, i) => {
      const vals = data.map((row) => cell(row[c]).slice(0, 60));
      return Math.max(headerRow[i].length, ...vals.map((v) => v.length));
    });

    // Header
    const line = columns.map((_, i) => headerRow[i].padEnd(widths[i])).join("  ");
    console.log(line);
    console.log(widths.map((w) => "─".repeat(w)).join("  "));

    // Rows
    for (const row of data) {
      const rowLine = columns
        .map((c, i) => cell(row[c]).slice(0, 60).padEnd(widths[i]))
        .join("  ");
      console.log(rowLine);
    }
  } else if (typeof data === "object" && data !== null) {
    // Single object — key: value pairs
    const entries = Object.entries(data as Record<string, unknown>);
    const maxKey = Math.max(...entries.map(([k]) => k.length));
    for (const [key, val] of entries) {
      console.log(`${key.padEnd(maxKey)}  ${cell(val)}`);
    }
  } else {
    console.log(String(data));
  }
}

/** Print an error and exit. */
export function error(message: string, code = 1): never {
  console.error(`error: ${message}`);
  process.exit(code);
}

/** Print a success message (TTY only, otherwise silent). */
export function success(message: string): void {
  if (isTTY) {
    console.log(`✓ ${message}`);
  }
}
