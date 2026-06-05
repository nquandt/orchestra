"use strict";

/**
 * Output formatter.
 *
 * - Non-TTY (piped): always JSON
 * - TTY: human-friendly table/plain
 * - --format flag overrides auto-detection
 */

const isTTY = process.stdout.isTTY;

/**
 * Print data to stdout.
 * @param {any} data — object, array, or string
 * @param {object} opts
 * @param {string} [opts.format] — "json", "table", "plain" (default: auto)
 * @param {string[]} [opts.columns] — column keys for table format
 * @param {Record<string, string>} [opts.headers] — display headers for columns
 */
function print(data, opts = {}) {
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
      const vals = data.map((row) => String(row[c] ?? "").slice(0, 60));
      return Math.max(headerRow[i].length, ...vals.map((v) => v.length));
    });

    // Header
    const line = columns.map((_, i) => headerRow[i].padEnd(widths[i])).join("  ");
    console.log(line);
    console.log(widths.map((w) => "─".repeat(w)).join("  "));

    // Rows
    for (const row of data) {
      const rowLine = columns
        .map((c, i) => String(row[c] ?? "").slice(0, 60).padEnd(widths[i]))
        .join("  ");
      console.log(rowLine);
    }
  } else if (typeof data === "object" && data !== null) {
    // Single object — key: value pairs
    const maxKey = Math.max(...Object.keys(data).map((k) => k.length));
    for (const [key, val] of Object.entries(data)) {
      console.log(`${key.padEnd(maxKey)}  ${val}`);
    }
  } else {
    console.log(String(data));
  }
}

/**
 * Print an error and exit.
 * @param {string} message
 * @param {number} [code=1]
 */
function error(message, code = 1) {
  console.error(`error: ${message}`);
  process.exit(code);
}

/**
 * Print a success message (TTY only, otherwise silent).
 */
function success(message) {
  if (isTTY) {
    console.log(`✓ ${message}`);
  }
}

module.exports = { print, error, success };
