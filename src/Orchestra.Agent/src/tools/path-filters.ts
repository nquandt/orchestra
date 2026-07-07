/** Directory name segments skipped by glob and grep fallback scans. */
export const SKIP_DIR_NAMES = new Set([
  ".git",
  "node_modules",
  "bin",
  "obj",
  "dist",
  ".next",
  ".orchestra",
  ".bun",
]);

export function shouldSkipRelativePath(relativePath: string): boolean {
  const parts = relativePath.split(/[/\\]/);
  return parts.some((part) => SKIP_DIR_NAMES.has(part));
}
