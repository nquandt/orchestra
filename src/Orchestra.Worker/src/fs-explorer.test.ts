import { describe, expect, test, beforeAll, afterAll } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fsDiff, fsList, fsRead, isFsCommand, workspaceChanges } from "./fs-explorer.js";
import type { WorkerContext } from "./context.js";

/**
 * A real git repo on disk, because every guard worth testing here is about what
 * the filesystem and git actually do — a mocked `readdirSync` would happily
 * "prove" that a traversal is blocked while the real one escaped.
 */
let root: string;
let outside: string;

function ctxFor(workspaceDir: string): WorkerContext {
  return { cfg: { workspaceDir, repoDir: workspaceDir, trunkBranch: "main" } } as unknown as WorkerContext;
}

beforeAll(() => {
  const base = mkdtempSync(join(tmpdir(), "orca-fs-"));
  root = join(base, "workspace");
  outside = join(base, "outside");
  mkdirSync(root, { recursive: true });
  mkdirSync(outside, { recursive: true });
  writeFileSync(join(outside, "secret.txt"), "do not read me");

  mkdirSync(join(root, "src"), { recursive: true });
  mkdirSync(join(root, "node_modules", "left-pad"), { recursive: true });
  writeFileSync(join(root, "src", "index.ts"), "export const answer = 42;\n");
  writeFileSync(join(root, "README.md"), "# hello\n");
  writeFileSync(join(root, "node_modules", "left-pad", "index.js"), "module.exports = 1;\n");
  writeFileSync(join(root, "logo.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01, 0x02]));

  const git = (...args: string[]) => execFileSync("git", args, { cwd: root, stdio: "pipe" });
  git("init", "-b", "main");
  git("config", "user.email", "test@example.com");
  git("config", "user.name", "Test");
  git("add", "-A");
  git("commit", "-m", "initial", "--no-gpg-sign");
});

afterAll(() => {
  try {
    rmSync(join(root, ".."), { recursive: true, force: true });
  } catch {}
});

describe("isFsCommand", () => {
  test("claims only the three fs verbs", () => {
    expect(isFsCommand("fs_list")).toBe(true);
    expect(isFsCommand("fs_read")).toBe(true);
    expect(isFsCommand("fs_diff")).toBe(true);
    expect(isFsCommand("follow_up")).toBe(false);
    expect(isFsCommand("cancel")).toBe(false);
  });
});

describe("path containment", () => {
  // The whole surface is caller-controlled strings, so each of these is a real
  // escape route rather than a hypothetical one.
  test("rejects a parent-relative traversal", () => {
    expect(() => fsRead(ctxFor(root), { path: "../outside/secret.txt" })).toThrow(/escapes the workspace/);
  });

  test("rejects a deeply nested traversal", () => {
    expect(() => fsRead(ctxFor(root), { path: "src/../../outside/secret.txt" })).toThrow(
      /escapes the workspace/,
    );
  });

  test("rejects an absolute path", () => {
    expect(() => fsRead(ctxFor(root), { path: join(outside, "secret.txt") })).toThrow(
      /must be relative|escapes the workspace/,
    );
  });

  test("rejects a symlink that points outside the workspace", () => {
    const link = join(root, "escape-link");
    try {
      symlinkSync(join(outside, "secret.txt"), link);
    } catch {
      return; // Unprivileged Windows cannot create symlinks; the lexical guards still apply.
    }
    expect(() => fsRead(ctxFor(root), { path: "escape-link" })).toThrow(/symlink/);
    rmSync(link, { force: true });
  });
});

describe("fsList", () => {
  test("lists a directory level and marks git status", () => {
    writeFileSync(join(root, "src", "index.ts"), "export const answer = 43;\n");
    const result = fsList(ctxFor(root), { path: "", depth: 2 });
    const paths = result.entries.map((e) => e.path);

    expect(paths).toContain("README.md");
    expect(paths).toContain("src/index.ts");
    const changed = result.entries.find((e) => e.path === "src/index.ts");
    expect(changed?.status?.trim()).toBe("M");
  });

  test("never exposes .git", () => {
    const result = fsList(ctxFor(root), { path: "", depth: 3 });
    expect(result.entries.some((e) => e.path === ".git" || e.path.startsWith(".git/"))).toBe(false);
  });

  test("lists node_modules but does not walk into it", () => {
    const result = fsList(ctxFor(root), { path: "", depth: 3 });
    const nm = result.entries.find((e) => e.path === "node_modules");
    expect(nm?.collapsed).toBe(true);
    expect(result.entries.some((e) => e.path.startsWith("node_modules/"))).toBe(false);
  });

  test("rejects listing a file", () => {
    expect(() => fsList(ctxFor(root), { path: "README.md" })).toThrow(/not a directory/);
  });
});

describe("fsRead", () => {
  test("returns text content", () => {
    const result = fsRead(ctxFor(root), { path: "README.md" });
    expect(result.binary).toBe(false);
    expect(result.content).toContain("# hello");
    expect(result.truncated).toBe(false);
  });

  test("flags a binary file instead of returning bytes", () => {
    const result = fsRead(ctxFor(root), { path: "logo.png" });
    expect(result.binary).toBe(true);
    expect(result.content).toBeUndefined();
  });

  test("truncates a file past the payload ceiling and says so", () => {
    const big = join(root, "big.txt");
    writeFileSync(big, "x".repeat(200 * 1024));
    const result = fsRead(ctxFor(root), { path: "big.txt" });
    expect(result.truncated).toBe(true);
    expect(Buffer.byteLength(result.content ?? "", "utf8")).toBeLessThanOrEqual(128 * 1024);
    expect(result.size).toBe(200 * 1024);
    rmSync(big, { force: true });
  });

  test("rejects reading a directory", () => {
    expect(() => fsRead(ctxFor(root), { path: "src" })).toThrow(/not a file/);
  });
});

describe("fsDiff", () => {
  test("includes uncommitted working-tree changes", () => {
    writeFileSync(join(root, "src", "index.ts"), "export const answer = 99;\n");
    const result = fsDiff(ctxFor(root), { path: undefined });
    expect(result.diff).toContain("src/index.ts");
    expect(result.diff).toContain("99");
  });

  test("includes untracked files, which git diff alone omits", () => {
    const brandNew = join(root, "src", "brand-new.ts");
    writeFileSync(brandNew, "export const fresh = true;\n");
    const result = fsDiff(ctxFor(root), { path: undefined });
    expect(result.diff).toContain("brand-new.ts");
    rmSync(brandNew, { force: true });
  });

  test("scopes to one path when asked", () => {
    const result = fsDiff(ctxFor(root), { path: "README.md" });
    expect(result.diff).not.toContain("src/index.ts");
  });
});

describe("workspaceChanges", () => {
  test("reports uncommitted edits, which is the auto-push-off case", () => {
    writeFileSync(join(root, "src", "index.ts"), "export const answer = 7;\n");
    const { files, diff } = workspaceChanges(ctxFor(root));

    const edited = files.find((f) => f.path === "src/index.ts");
    expect(edited).toBeDefined();
    expect(edited?.status).toBe("M");
    expect(edited?.insertions).toBeGreaterThan(0);
    expect(diff).toContain("src/index.ts");
  });

  test("reports an untracked file as an addition", () => {
    const added = join(root, "src", "added.ts");
    writeFileSync(added, "export const a = 1;\nexport const b = 2;\n");
    const { files, diff } = workspaceChanges(ctxFor(root));

    const entry = files.find((f) => f.path === "src/added.ts");
    expect(entry?.status).toBe("A");
    expect(entry?.insertions).toBe(2);
    expect(entry?.deletions).toBe(0);
    // The synthesized patch must be parseable by an ordinary unified-diff reader.
    expect(diff).toContain("--- /dev/null");
    expect(diff).toContain("+++ b/src/added.ts");
    expect(diff).toContain("@@ -0,0 +1,2 @@");
    rmSync(added, { force: true });
  });

  test("returns nothing for a clean tree", () => {
    execFileSync("git", ["checkout", "--", "."], { cwd: root, stdio: "pipe" });
    const { files } = workspaceChanges(ctxFor(root));
    expect(files).toEqual([]);
  });
});
