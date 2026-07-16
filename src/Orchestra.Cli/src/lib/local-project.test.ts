import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  clearLocalProject,
  findLocalProjectFile,
  readLocalProject,
  resolveProjectContext,
  writeLocalProject,
} from "./local-project.ts";

const dirs: string[] = [];

function tempRepo(subdirs: string[] = []): string {
  const root = mkdtempSync(join(tmpdir(), "orca-project-"));
  dirs.push(root);
  mkdirSync(join(root, ".orchestra"), { recursive: true });
  for (const sub of subdirs) mkdirSync(join(root, sub), { recursive: true });
  return root;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  delete process.env.ORCA_PROJECT_ID;
});

describe("local project binding", () => {
  test("readLocalProject walks up from nested cwd", () => {
    const root = tempRepo(["src", "app"]);
    writeFileSync(
      join(root, ".orchestra", "project.json"),
      JSON.stringify({ projectId: "abc123", projectName: "demo" }),
    );

    const nested = join(root, "src", "app");
    expect(readLocalProject(nested)).toEqual({
      projectId: "abc123",
      projectName: "demo",
      path: join(root, ".orchestra", "project.json"),
    });
  });

  test("writeLocalProject creates binding under repo root", () => {
    const root = tempRepo(["pkg"]);
    const path = writeLocalProject({ projectId: "deadbeef0123", projectName: "My Repo" }, join(root, "pkg"));
    expect(path).toBe(join(root, ".orchestra", "project.json"));
    expect(readLocalProject(root)?.projectId).toBe("deadbeef0123");
  });

  test("clearLocalProject removes binding", () => {
    const root = tempRepo();
    writeLocalProject({ projectId: "abc123" }, root);
    expect(clearLocalProject(root)).toBe(true);
    expect(findLocalProjectFile(root)).toBeNull();
    expect(clearLocalProject(root)).toBe(false);
  });

  test("resolveProjectContext prefers ORCA_PROJECT_ID over local file", () => {
    const root = tempRepo();
    writeLocalProject({ projectId: "local-id", projectName: "local" }, root);
    process.env.ORCA_PROJECT_ID = "env-id";

    expect(resolveProjectContext(root)).toEqual({ projectId: "env-id", source: "env" });
  });

  test("resolveProjectContext reads local file when env unset", () => {
    const root = tempRepo();
    const path = writeLocalProject({ projectId: "local-id", projectName: "local" }, root);
    expect(resolveProjectContext(root)).toEqual({
      projectId: "local-id",
      projectName: "local",
      source: "local",
      path,
    });
  });
});
