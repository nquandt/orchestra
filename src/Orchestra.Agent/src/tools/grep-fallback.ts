import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

import { SKIP_DIR_NAMES } from "./path-filters.js";

const MAX_FILES = 2000;
const MAX_FILE_BYTES = 512_000;
const MAX_MATCH_LINES = 500;

/**
 * Pure-JS content search when ripgrep is unavailable (standalone binary, minimal install).
 * Slower than rg but keeps the grep tool usable everywhere.
 */
export function searchFilesFallback(
  pattern: string,
  rootPath: string,
  caseInsensitive: boolean,
): string {
  let regex: RegExp;
  try {
    regex = new RegExp(pattern, caseInsensitive ? "i" : "");
  } catch (err) {
    return `Error: invalid regex pattern: ${(err as Error).message}`;
  }

  const matches: string[] = [];
  let filesVisited = 0;

  const walk = (dir: string, relPrefix: string): void => {
    if (filesVisited >= MAX_FILES || matches.length >= MAX_MATCH_LINES) return;
    let entries: string[];
    try {
      entries = readdirSync(dir);
    } catch {
      return;
    }
    for (const name of entries) {
      if (filesVisited >= MAX_FILES || matches.length >= MAX_MATCH_LINES) return;
      if (name.startsWith(".") && name !== ".env.example") continue;
      const abs = join(dir, name);
      const rel = relPrefix ? `${relPrefix}/${name}` : name;
      let st;
      try {
        st = statSync(abs);
      } catch {
        continue;
      }
      if (st.isDirectory()) {
        if (SKIP_DIR_NAMES.has(name)) continue;
        walk(abs, rel);
        continue;
      }
      if (!st.isFile() || st.size > MAX_FILE_BYTES) continue;
      filesVisited++;
      let text: string;
      try {
        text = readFileSync(abs, "utf8");
      } catch {
        continue;
      }
      if (text.includes("\0")) continue;
      const lines = text.split("\n");
      for (let i = 0; i < lines.length; i++) {
        if (matches.length >= MAX_MATCH_LINES) return;
        if (regex.test(lines[i]!)) {
          matches.push(`${rel}:${i + 1}:${lines[i]}`);
        }
      }
    }
  };

  walk(rootPath, "");
  if (matches.length === 0) return "(no matches)";
  if (matches.length >= MAX_MATCH_LINES) {
    matches.push(`… truncated at ${MAX_MATCH_LINES} matches`);
  }
  return matches.join("\n");
}
