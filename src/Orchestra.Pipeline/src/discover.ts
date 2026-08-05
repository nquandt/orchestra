import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";

/** Capabilities the sandbox image already provides — always unioned into discovery. */
export const SANDBOX_BASE_CAPABILITIES = ["bun", "docker"] as const;

/**
 * Unified scan policy (bounded — not a full unbounded repo walk):
 *
 * 1. **Root** — always included as a scan location.
 * 2. **Single manifest walk** — one recursive pass (max depth `MAX_MANIFEST_DEPTH`)
 *    matching every registered manifest filename/suffix across ecosystems.
 * 3. **Workspace expansion** — manifests that declare members (`package.json` workspaces,
 *    `pnpm-workspace.yaml`, `lerna.json`, `go.work`, `Cargo.toml` `[workspace]`) add
 *    their member directories as additional scan locations.
 *
 * Junk dirs (`node_modules`, `.git`, `target`, …) are never entered.
 */
export const MAX_MANIFEST_DEPTH = 4;

/** @deprecated Use MAX_MANIFEST_DEPTH */
export const MAX_WORKSPACE_MANIFEST_DEPTH = MAX_MANIFEST_DEPTH;
/** @deprecated Use MAX_MANIFEST_DEPTH */
export const MAX_MONOREPO_DIR_DEPTH = MAX_MANIFEST_DEPTH;
/** @deprecated Use MAX_MANIFEST_DEPTH */
export const MAX_PACKAGE_JSON_DEPTH = MAX_MANIFEST_DEPTH;
/** @deprecated Use MAX_MANIFEST_DEPTH */
export const MAX_PROJECT_GLOB_DEPTH = MAX_MANIFEST_DEPTH;

export const SKIP_SCAN_DIRS = new Set([
  ".git",
  ".orchestra",
  ".turbo",
  ".next",
  ".nuxt",
  ".svelte-kit",
  "node_modules",
  "dist",
  "build",
  "out",
  "target",
  "vendor",
  "coverage",
  "__pycache__",
  ".venv",
  "venv",
  "bin",
  "obj",
]);

export type DiscoveredMarkerKind =
  | "package.json"
  | "package-lock.json"
  | "bun.lock"
  | "bunfig.toml"
  | "pnpm-lock.yaml"
  | "pnpm-workspace.yaml"
  | "lerna.json"
  | "yarn.lock"
  | "csproj"
  | "sln"
  | "global.json"
  | "Cargo.toml"
  | "rust-toolchain.toml"
  | "go.mod"
  | "go.work"
  | "pyproject.toml"
  | "requirements.txt"
  | "Pipfile"
  | "poetry.lock"
  | "Gemfile"
  | "build.gradle"
  | "build.gradle.kts"
  | "pom.xml"
  | "composer.json"
  | "validate.sh";

export interface DiscoveredMarker {
  kind: DiscoveredMarkerKind;
  /** Repo-relative path to the marker file. */
  relativePath: string;
  capability: string;
}

export type PackageManager = "npm" | "bun" | "pnpm" | "yarn";

export interface RepoDiscovery {
  repoDir: string;
  capabilities: Set<string>;
  markers: DiscoveredMarker[];
  packageManager: PackageManager | null;
  /** Repo-relative directory for npm/bun install ("" = repo root). */
  jsRoot: string | null;
  /** Locations scanned (repo-relative) — useful for logs and tests. */
  scanLocations: string[];
}

interface ManifestSpec {
  kind: DiscoveredMarkerKind;
  capability: string;
  /** Exact filename match (e.g. package.json, go.mod). */
  exactName?: string;
  /** Suffix match (e.g. .csproj, .sln). */
  suffix?: string;
  /** When found, parse member paths and add them as scan locations. */
  expandsWorkspaces?: boolean;
}

/** Every manifest type we recognize — one walk, same depth limit for all. */
const MANIFEST_SPECS: ManifestSpec[] = [
  // JavaScript / TypeScript
  { exactName: "package.json", kind: "package.json", capability: "node", expandsWorkspaces: true },
  { exactName: "package-lock.json", kind: "package-lock.json", capability: "node" },
  { exactName: "bun.lock", kind: "bun.lock", capability: "bun" },
  { exactName: "bunfig.toml", kind: "bunfig.toml", capability: "bun" },
  { exactName: "pnpm-lock.yaml", kind: "pnpm-lock.yaml", capability: "node" },
  { exactName: "pnpm-workspace.yaml", kind: "pnpm-workspace.yaml", capability: "node", expandsWorkspaces: true },
  { exactName: "lerna.json", kind: "lerna.json", capability: "node", expandsWorkspaces: true },
  { exactName: "yarn.lock", kind: "yarn.lock", capability: "node" },
  // .NET
  { exactName: "global.json", kind: "global.json", capability: "dotnet" },
  { suffix: ".csproj", kind: "csproj", capability: "dotnet" },
  { suffix: ".sln", kind: "sln", capability: "dotnet" },
  // Rust
  { exactName: "Cargo.toml", kind: "Cargo.toml", capability: "rust", expandsWorkspaces: true },
  { exactName: "rust-toolchain.toml", kind: "rust-toolchain.toml", capability: "rust" },
  // Go
  { exactName: "go.mod", kind: "go.mod", capability: "go" },
  { exactName: "go.work", kind: "go.work", capability: "go", expandsWorkspaces: true },
  // Python
  { exactName: "pyproject.toml", kind: "pyproject.toml", capability: "python" },
  { exactName: "requirements.txt", kind: "requirements.txt", capability: "python" },
  { exactName: "Pipfile", kind: "Pipfile", capability: "python" },
  { exactName: "poetry.lock", kind: "poetry.lock", capability: "python" },
  // JVM
  { exactName: "pom.xml", kind: "pom.xml", capability: "java" },
  { exactName: "build.gradle", kind: "build.gradle", capability: "java" },
  { exactName: "build.gradle.kts", kind: "build.gradle.kts", capability: "java" },
  // Other
  { exactName: "Gemfile", kind: "Gemfile", capability: "ruby" },
  { exactName: "composer.json", kind: "composer.json", capability: "php" },
];

const JS_LOCKFILES: Array<{ name: string; kind: DiscoveredMarkerKind; capability: string }> = [
  { name: "package-lock.json", kind: "package-lock.json", capability: "node" },
  { name: "pnpm-lock.yaml", kind: "pnpm-lock.yaml", capability: "node" },
  { name: "yarn.lock", kind: "yarn.lock", capability: "node" },
  { name: "bun.lock", kind: "bun.lock", capability: "bun" },
];

function readJsonSafe(path: string): unknown {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return null;
  }
}

function normalizeRelPath(...parts: string[]): string {
  return parts
    .filter(Boolean)
    .join("/")
    // Repo-relative paths are always "/"-separated, including on a Windows host, because
    // they are keyed, depth-counted by splitting on "/", and reported to Linux sandboxes.
    .replace(/\\/g, "/")
    .replace(/\/+/g, "/")
    .replace(/\/$/, "");
}

function relDirOf(relPath: string): string {
  const dir = dirname(relPath);
  return dir === "." ? "" : dir;
}

function walkBounded(
  repoDir: string,
  options: {
    maxDepth: number;
    relDir?: string;
    onFile: (relPath: string, fileName: string) => void;
  },
): void {
  const seen = new Set<string>();

  const walk = (relDir: string, depth: number): void => {
    if (depth > options.maxDepth) return;
    const absDir = join(repoDir, relDir);
    if (!existsSync(absDir)) return;

    let entries;
    try {
      entries = readdirSync(absDir, { withFileTypes: true });
    } catch {
      return;
    }

    for (const entry of entries) {
      if (SKIP_SCAN_DIRS.has(entry.name)) continue;
      const relPath = normalizeRelPath(relDir, entry.name);
      if (entry.isFile()) {
        if (seen.has(relPath)) continue;
        seen.add(relPath);
        options.onFile(relPath, entry.name);
      } else if (entry.isDirectory()) {
        walk(relPath, depth + 1);
      }
    }
  };

  walk(options.relDir ?? "", 0);
}

function matchManifestSpec(fileName: string): ManifestSpec | null {
  for (const spec of MANIFEST_SPECS) {
    if (spec.exactName && fileName === spec.exactName) return spec;
    if (spec.suffix && fileName.endsWith(spec.suffix)) return spec;
  }
  return null;
}

/** Expand workspace globs relative to `absBaseDir`; returns repo-relative paths. */
export function expandWorkspacePatterns(
  repoDir: string,
  absBaseDir: string,
  workspaces: unknown,
): string[] {
  if (!Array.isArray(workspaces)) return [];
  const relPrefix = absBaseDir === repoDir ? "" : normalizeRelPath(absBaseDir.slice(repoDir.length + 1));
  const paths: string[] = [];

  for (const ws of workspaces) {
    if (typeof ws !== "string" || !ws.trim()) continue;
    const pattern = ws.trim();
    if (pattern.includes("*")) {
      const star = pattern.indexOf("*");
      const prefix = pattern.slice(0, star).replace(/\/$/, "");
      const suffix = pattern.slice(star + 1);
      const parent = join(absBaseDir, prefix);
      if (!existsSync(parent)) continue;
      for (const entry of readdirSync(parent, { withFileTypes: true })) {
        if (!entry.isDirectory() || SKIP_SCAN_DIRS.has(entry.name)) continue;
        paths.push(normalizeRelPath(relPrefix, prefix, entry.name, suffix));
      }
    } else {
      paths.push(normalizeRelPath(relPrefix, pattern));
    }
  }

  return paths;
}

function parseWorkspaceMembers(repoDir: string, relPath: string, spec: ManifestSpec): string[] {
  const absPath = join(repoDir, relPath);
  const baseDir = dirname(absPath);

  if (spec.kind === "pnpm-workspace.yaml") {
    try {
      const parsed = Bun.YAML.parse(readFileSync(absPath, "utf8")) as { packages?: unknown };
      return expandWorkspacePatterns(repoDir, baseDir, parsed.packages);
    } catch {
      return [];
    }
  }

  if (spec.kind === "lerna.json") {
    const parsed = readJsonSafe(absPath) as { packages?: unknown } | null;
    return expandWorkspacePatterns(repoDir, baseDir, parsed?.packages);
  }

  if (spec.kind === "package.json") {
    const parsed = readJsonSafe(absPath) as { workspaces?: unknown } | null;
    return expandWorkspacePatterns(repoDir, baseDir, parsed?.workspaces);
  }

  if (spec.kind === "Cargo.toml") {
    try {
      const text = readFileSync(absPath, "utf8");
      const members: string[] = [];
      const section = /\[workspace\][\s\S]*?members\s*=\s*\[([\s\S]*?)\]/m.exec(text);
      if (!section?.[1]) return [];
      for (const match of section[1].matchAll(/"([^"]+)"/g)) {
        if (match[1]) members.push(match[1]);
      }
      return expandWorkspacePatterns(repoDir, baseDir, members);
    } catch {
      return [];
    }
  }

  if (spec.kind === "go.work") {
    try {
      const text = readFileSync(absPath, "utf8");
      const useBlock = /use\s*\(([\s\S]*?)\)/m.exec(text);
      if (!useBlock?.[1]) return [];
      const dirs: string[] = [];
      for (const line of useBlock[1].split("\n")) {
        const trimmed = line.trim().replace(/,$/, "");
        if (trimmed.startsWith("./") || trimmed.startsWith("../") || /^[a-zA-Z0-9_./-]+$/.test(trimmed)) {
          dirs.push(trimmed.replace(/^\.\//, ""));
        }
      }
      return expandWorkspacePatterns(repoDir, baseDir, dirs);
    } catch {
      return [];
    }
  }

  return [];
}

function markerAt(repoDir: string, relDir: string, fileName: string): string | null {
  const relPath = normalizeRelPath(relDir, fileName);
  return existsSync(join(repoDir, relPath)) ? relPath : null;
}

interface BoundedManifestResult {
  markers: DiscoveredMarker[];
  manifestDirs: Set<string>;
  workspacePaths: Set<string>;
}

function collectBoundedManifests(repoDir: string): BoundedManifestResult {
  const markers: DiscoveredMarker[] = [];
  const manifestDirs = new Set<string>([""]);
  const workspacePaths = new Set<string>();
  const seen = new Set<string>();

  const push = (kind: DiscoveredMarkerKind, relativePath: string, capability: string) => {
    const key = `${kind}:${relativePath}`;
    if (seen.has(key)) return;
    seen.add(key);
    markers.push({ kind, relativePath, capability });
    manifestDirs.add(relDirOf(relativePath));
  };

  walkBounded(repoDir, {
    maxDepth: MAX_MANIFEST_DEPTH,
    onFile: (relPath, fileName) => {
      const spec = matchManifestSpec(fileName);
      if (spec) {
        push(spec.kind, relPath, spec.capability);
        if (spec.expandsWorkspaces) {
          for (const member of parseWorkspaceMembers(repoDir, relPath, spec)) {
            workspacePaths.add(member);
          }
        }
        if (spec.kind === "package.json") {
          const relDir = relDirOf(relPath);
          for (const lock of JS_LOCKFILES) {
            const lockPath = markerAt(repoDir, relDir, lock.name);
            if (lockPath) push(lock.kind, lockPath, lock.capability);
          }
        }
      }

      // validate.sh anywhere within depth (typically <dir>/scripts/validate.sh)
      if (fileName === "validate.sh" && relPath.endsWith("scripts/validate.sh")) {
        push("validate.sh", relPath, "bash");
      }
    },
  });

  return { markers, manifestDirs, workspacePaths };
}

function collectScanLocations(repoDir: string, result: BoundedManifestResult): string[] {
  const locations = new Set<string>([""]);
  for (const dir of result.manifestDirs) locations.add(dir);
  for (const path of result.workspacePaths) locations.add(path);
  return [...locations].sort();
}

function pathDepth(relPath: string): number {
  if (!relPath) return 0;
  return relPath.split("/").filter(Boolean).length;
}

function inferJsRoot(repoDir: string, markers: DiscoveredMarker[]): string | null {
  const pkgMarkers = markers.filter((m) => m.kind === "package.json");
  if (pkgMarkers.length === 0) return null;

  const candidates = pkgMarkers.map((m) => {
    const dir = relDirOf(m.relativePath);
    const pkg = readJsonSafe(join(repoDir, m.relativePath)) as {
      workspaces?: unknown;
      scripts?: Record<string, unknown>;
    } | null;
    const hasWorkspaces = Array.isArray(pkg?.workspaces) && pkg.workspaces.length > 0;
    const hasBuild = typeof pkg?.scripts?.build === "string" && pkg.scripts.build.trim().length > 0;
    const hasLockfile = markers.some(
      (mark) =>
        mark.kind !== "package.json" &&
        ["package-lock.json", "pnpm-lock.yaml", "yarn.lock", "bun.lock"].includes(mark.kind) &&
        relDirOf(mark.relativePath) === dir,
    );
    const score =
      (hasWorkspaces ? 100 : 0) +
      (hasLockfile ? 50 : 0) +
      (hasBuild ? 25 : 0) +
      (dir === "" ? 10 : 0);
    return { dir, depth: pathDepth(dir), score };
  });

  candidates.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return a.depth - b.depth;
  });

  return candidates[0]?.dir ?? null;
}

function inferPackageManager(markers: DiscoveredMarker[]): PackageManager | null {
  const kinds = new Set(markers.map((m) => m.kind));
  if (kinds.has("package-lock.json")) return "npm";
  if (kinds.has("pnpm-lock.yaml") || kinds.has("pnpm-workspace.yaml")) return "pnpm";
  if (kinds.has("yarn.lock")) return "yarn";
  if (kinds.has("bun.lock") || kinds.has("bunfig.toml")) return "bun";
  if (kinds.has("package.json")) return "npm";
  return null;
}

function inferCapabilities(markers: DiscoveredMarker[]): Set<string> {
  const caps = new Set<string>(SANDBOX_BASE_CAPABILITIES);
  for (const marker of markers) {
    caps.add(marker.capability);
  }
  if (caps.has("node")) caps.add("bun");
  return caps;
}

/** Discover toolchain markers and capabilities for a cloned repo. */
export function discoverRepo(repoDir: string): RepoDiscovery {
  const bounded = collectBoundedManifests(repoDir);
  const scanLocations = collectScanLocations(repoDir, bounded);

  return {
    repoDir,
    capabilities: inferCapabilities(bounded.markers),
    markers: bounded.markers,
    packageManager: inferPackageManager(bounded.markers),
    jsRoot: inferJsRoot(repoDir, bounded.markers),
    scanLocations,
  };
}

/** Format discovery for logs / CLI output. */
export function formatDiscoverySummary(discovery: RepoDiscovery): string {
  const lines = [
    `discovered toolchain at ${discovery.repoDir}`,
    `  scan: unified manifest walk (all ecosystems, depth<=${MAX_MANIFEST_DEPTH}) + workspace expansion`,
    `  locations: ${discovery.scanLocations.length === 0 ? "(none)" : discovery.scanLocations.map((p) => p || ".").join(", ")}`,
    `  capabilities: ${[...discovery.capabilities].sort().join(", ") || "(none)"}`,
  ];
  if (discovery.jsRoot !== null) {
    lines.push(`  js root: ${discovery.jsRoot || "."}`);
  }
  if (discovery.packageManager) {
    lines.push(`  package manager: ${discovery.packageManager}`);
  }
  if (discovery.markers.length > 0) {
    lines.push("  markers:");
    for (const marker of discovery.markers) {
      lines.push(`    - ${marker.relativePath} → ${marker.capability} (${marker.kind})`);
    }
  } else {
    lines.push("  markers: (none)");
  }
  return lines.join("\n");
}
