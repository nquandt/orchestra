import { describe, expect, test, beforeEach, afterAll } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { editTool } from "./edit.js";

/**
 * CRLF checkouts.
 *
 * The read tool hands the model text containing `\r\n`; the model composes
 * `old_string` with plain `\n`, because that is what models emit. The exact match
 * then failed on a string the file demonstrably contained, and the agent was told
 * "old_string not found" about text it had just read. Two observed sessions hit
 * this twice each, on the same file, against a repo cloned from Azure DevOps.
 */
let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "orca-edit-"));
});

afterAll(() => {
  try {
    rmSync(dir, { recursive: true, force: true });
  } catch {}
});

const ctx = () => ({ cwd: dir }) as never;

describe("edit on a CRLF file", () => {
  test("matches an LF needle against CRLF content", async () => {
    const file = join(dir, "todo.ts");
    writeFileSync(file, "export interface Todo {\r\n  id: string;\r\n  done: boolean;\r\n}\r\n");

    const result = await editTool.execute(
      {
        path: "todo.ts",
        old_string: "  id: string;\n  done: boolean;",
        new_string: "  id: string;\n  done: boolean;\n  title: string;",
      },
      ctx(),
    );

    expect(result.isError).toBe(false);
    expect(readFileSync(file, "utf8")).toContain("title: string;");
  });

  test("keeps the file CRLF, so a one-line edit stays a one-line diff", async () => {
    const file = join(dir, "todo.ts");
    writeFileSync(file, "line one\r\nline two\r\nline three\r\n");

    await editTool.execute(
      { path: "todo.ts", old_string: "line one\nline two", new_string: "line one\nline TWO" },
      ctx(),
    );

    const after = readFileSync(file, "utf8");
    expect(after).toContain("line TWO");
    // The decisive assertion: no lone LF was introduced anywhere.
    expect(/(?<!\r)\n/.test(after)).toBe(false);
  });

  test("an exact CRLF needle still matches, unchanged", async () => {
    const file = join(dir, "a.txt");
    writeFileSync(file, "alpha\r\nbeta\r\n");
    const result = await editTool.execute(
      { path: "a.txt", old_string: "alpha\r\nbeta", new_string: "alpha\r\ngamma" },
      ctx(),
    );
    expect(result.isError).toBe(false);
    expect(readFileSync(file, "utf8")).toContain("gamma");
  });

  test("genuinely absent text is still reported as absent", async () => {
    const file = join(dir, "a.txt");
    writeFileSync(file, "alpha\r\nbeta\r\n");
    const result = await editTool.execute(
      { path: "a.txt", old_string: "nowhere\nto be found", new_string: "x" },
      ctx(),
    );
    expect(result.isError).toBe(true);
    expect(result.content).toContain("not found");
  });
});

describe("edit on an LF file", () => {
  test("behaves exactly as before", async () => {
    const file = join(dir, "a.txt");
    writeFileSync(file, "alpha\nbeta\ngamma\n");
    const result = await editTool.execute(
      { path: "a.txt", old_string: "alpha\nbeta", new_string: "alpha\nBETA" },
      ctx(),
    );
    expect(result.isError).toBe(false);
    const after = readFileSync(file, "utf8");
    expect(after).toBe("alpha\nBETA\ngamma\n");
    expect(after.includes("\r")).toBe(false);
  });

  test("still refuses an ambiguous match without replace_all", async () => {
    const file = join(dir, "a.txt");
    writeFileSync(file, "dup\ndup\n");
    const result = await editTool.execute(
      { path: "a.txt", old_string: "dup", new_string: "x" },
      ctx(),
    );
    expect(result.isError).toBe(true);
    expect(result.content).toContain("2 locations");
  });
});
