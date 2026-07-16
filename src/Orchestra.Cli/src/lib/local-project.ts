/**
 * Repo-local Orchestra project binding (`.orchestra/project.json`).
 *
 * Walk-up discovery from cwd so subdirectories inherit the repo root binding.
 * Sandbox `ORCA_PROJECT_ID` still wins over this file in getConfig().
 */

import { execSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

export const LOCAL_PROJECT_REL = join(".orchestra", "project.json");

export interface LocalProjectBinding {
  projectId: string;
  projectName?: string;
  setAt?: string;
}

export interface ResolvedLocalProject extends LocalProjectBinding {
  path: string;
}

/** Walk up from `startDir` until `.orchestra/project.json` is found. */
export function findLocalProjectFile(startDir = process.cwd()): string | null {
  let dir = startDir;
  for (let depth = 0; depth < 32; depth++) {
    const path = join(dir, LOCAL_PROJECT_REL);
    if (existsSync(path)) return path;
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return null;
}

/** Read the nearest `.orchestra/project.json` above `startDir`, if any. */
export function readLocalProject(startDir = process.cwd()): ResolvedLocalProject | null {
  const path = findLocalProjectFile(startDir);
  if (!path) return null;
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8")) as Partial<LocalProjectBinding>;
    if (typeof parsed.projectId !== "string" || !parsed.projectId.trim()) return null;
    return {
      projectId: parsed.projectId.trim(),
      projectName: typeof parsed.projectName === "string" ? parsed.projectName : undefined,
      setAt: typeof parsed.setAt === "string" ? parsed.setAt : undefined,
      path,
    };
  } catch {
    return null;
  }
}

/** Git root for `startDir`, or null when not inside a repo. */
export function gitRepoRoot(startDir = process.cwd()): string | null {
  try {
    const root = execSync("git rev-parse --show-toplevel", {
      cwd: startDir,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    return root || null;
  } catch {
    return null;
  }
}

/** Directory where a new binding should be written (git root, else nearest .orchestra/.git parent). */
export function projectBindingRoot(startDir = process.cwd()): string {
  const git = gitRepoRoot(startDir);
  if (git) return git;

  let dir = startDir;
  for (let depth = 0; depth < 32; depth++) {
    if (existsSync(join(dir, ".orchestra")) || existsSync(join(dir, ".git"))) return dir;
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }

  return startDir;
}

/** Persist `.orchestra/project.json` under the repo root. Returns the file path. */
export function writeLocalProject(binding: LocalProjectBinding, startDir = process.cwd()): string {
  const root = projectBindingRoot(startDir);
  const dir = join(root, ".orchestra");
  const path = join(dir, "project.json");
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    path,
    JSON.stringify(
      {
        projectId: binding.projectId,
        projectName: binding.projectName,
        setAt: binding.setAt ?? new Date().toISOString(),
      },
      null,
      2,
    ) + "\n",
  );
  return path;
}

/** Remove `.orchestra/project.json` under the repo root. Returns true if a file was removed. */
export function clearLocalProject(startDir = process.cwd()): boolean {
  const path = join(projectBindingRoot(startDir), LOCAL_PROJECT_REL);
  if (!existsSync(path)) return false;
  unlinkSync(path);
  return true;
}

export type ProjectContextSource = "env" | "local" | "none";

/** Effective project id + source for diagnostics (`orca project`, `orca whoami`). */
export function resolveProjectContext(startDir = process.cwd()): {
  projectId: string;
  projectName?: string;
  source: ProjectContextSource;
  path?: string;
} {
  if (process.env.ORCA_PROJECT_ID) {
    return { projectId: process.env.ORCA_PROJECT_ID, source: "env" };
  }
  const local = readLocalProject(startDir);
  if (local) {
    return {
      projectId: local.projectId,
      projectName: local.projectName,
      source: "local",
      path: local.path,
    };
  }
  return { projectId: "", source: "none" };
}
