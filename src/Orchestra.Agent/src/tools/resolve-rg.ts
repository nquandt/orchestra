import { existsSync } from "node:fs";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);

let cached: string | null | undefined;

/**
 * Resolve ripgrep binary: bundled @vscode/ripgrep (npm/bun install) first, then PATH.
 * Returns null when neither is available — callers should use the JS search fallback.
 */
export function resolveRgPath(): string | null {
  if (cached !== undefined) return cached;

  try {
    const { rgPath } = require("@vscode/ripgrep") as { rgPath: string };
    if (rgPath && existsSync(rgPath)) {
      cached = rgPath;
      return cached;
    }
  } catch {
    // @vscode/ripgrep not installed (e.g. minimal standalone binary without node_modules)
  }

  cached = Bun.which("rg") ?? null;
  return cached;
}

/** Reset cached path (tests only). */
export function resetRgPathCache(): void {
  cached = undefined;
}
