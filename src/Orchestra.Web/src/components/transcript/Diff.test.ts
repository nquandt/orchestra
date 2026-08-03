import { describe, expect, it } from 'vitest';
import { looksLikeDiff, parseUnifiedDiff } from './Diff';
import { looksLikePathList } from './FileTree';

const GIT_PATCH = `diff --git a/src/router.tsx b/src/router.tsx
index 1234567..89abcde 100644
--- a/src/router.tsx
+++ b/src/router.tsx
@@ -10,7 +10,8 @@ const rootRoute = createRootRoute({
 const indexRoute = createRoute({
   getParentRoute: () => rootRoute,
-  path: '/',
+  path: '/home',
+  // moved
 });
`;

describe('looksLikeDiff', () => {
  it('recognises a unified diff by its hunk header', () => {
    expect(looksLikeDiff(GIT_PATCH)).toBe(true);
  });

  it('does not claim prose that merely mentions diffs', () => {
    expect(looksLikeDiff('I ran git diff --git and looked at the output')).toBe(false);
  });

  it('does not claim a bulleted list that starts lines with + and -', () => {
    // The reason the sniff keys on hunk headers rather than on leading +/-.
    expect(looksLikeDiff('- removed a thing\n- removed another\n+ added one back')).toBe(false);
  });

  it('does not claim empty output', () => {
    expect(looksLikeDiff('')).toBe(false);
  });
});

describe('parseUnifiedDiff', () => {
  it('extracts the file path from the git header', () => {
    const [file] = parseUnifiedDiff(GIT_PATCH);
    expect(file.path).toBe('src/router.tsx');
  });

  it('counts additions and removals', () => {
    const [file] = parseUnifiedDiff(GIT_PATCH);
    expect(file.added).toBe(2);
    expect(file.removed).toBe(1);
  });

  it('numbers lines from the hunk header, skipping the side a line is absent from', () => {
    const [file] = parseUnifiedDiff(GIT_PATCH);
    const add = file.lines.find((l) => l.kind === 'add')!;
    const del = file.lines.find((l) => l.kind === 'del')!;
    expect(add.oldNo).toBeUndefined();
    expect(del.newNo).toBeUndefined();
    // First context line is old 10 / new 10, per `@@ -10,7 +10,8 @@`.
    const ctx = file.lines.find((l) => l.kind === 'ctx')!;
    expect(ctx.oldNo).toBe(10);
    expect(ctx.newNo).toBe(10);
  });

  it('strips the leading marker from the rendered text', () => {
    const [file] = parseUnifiedDiff(GIT_PATCH);
    const add = file.lines.find((l) => l.kind === 'add')!;
    expect(add.text).toBe("  path: '/home',");
    expect(add.text.startsWith('+')).toBe(false);
  });

  it('handles a multi-file patch', () => {
    const two = `${GIT_PATCH}diff --git a/src/App.tsx b/src/App.tsx
--- a/src/App.tsx
+++ b/src/App.tsx
@@ -1,3 +1,3 @@
-old
+new
`;
    const files = parseUnifiedDiff(two);
    expect(files.map((f) => f.path)).toEqual(['src/router.tsx', 'src/App.tsx']);
  });

  it('handles a bare unified diff with no git header', () => {
    const bare = `--- a/notes.txt
+++ b/notes.txt
@@ -1,2 +1,2 @@
-before
+after
`;
    const [file] = parseUnifiedDiff(bare);
    expect(file.path).toBe('notes.txt');
    expect(file.added).toBe(1);
    expect(file.removed).toBe(1);
  });

  it('returns nothing for text that is not a diff', () => {
    expect(parseUnifiedDiff('just some output')).toEqual([]);
  });
});

describe('looksLikePathList', () => {
  it('recognises a recursive listing', () => {
    expect(
      looksLikePathList('src/app/main.ts\nsrc/app/util.ts\nsrc/index.ts\ntests/app.test.ts'),
    ).toBe(true);
  });

  it('rejects prose', () => {
    expect(
      looksLikePathList('I looked at the files and\nfound a problem in the router\nand fixed it'),
    ).toBe(false);
  });

  it('rejects columnar command output like ls -la', () => {
    // Rendering `ls -la` as a tree would be actively misleading, so the sniff
    // requires no internal whitespace.
    const lsLa = 'total 8\ndrwxr-xr-x 2 root root 4096 Aug  1 13:27 .\ndrwxr-xr-x 1 root root 4096 Aug  1 13:27 ..';
    expect(looksLikePathList(lsLa)).toBe(false);
  });

  it('rejects too few lines to be worth a tree', () => {
    expect(looksLikePathList('src/a.ts\nsrc/b.ts')).toBe(false);
  });
});
