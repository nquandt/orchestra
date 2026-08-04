import { describe, expect, test } from 'vitest';
import { splitPatchByFile } from './patch';

/**
 * Regression cover for the crash this feature shipped with internally.
 *
 * `PatchDiff` throws on a patch containing more than one file, and a thrown
 * error in a render path takes down everything above it — here, the whole
 * session page including the transcript and composer. A two-file turn is the
 * most ordinary thing an agent does; the bug survived unit tests, a 24-assertion
 * end-to-end run, and one live browser check purely because every one of them
 * happened to involve a single changed file.
 */
describe('splitPatchByFile', () => {
  const twoFiles = [
    'diff --git a/src/greeter.ts b/src/greeter.ts',
    'new file mode 100644',
    '--- /dev/null',
    '+++ b/src/greeter.ts',
    '@@ -0,0 +1,2 @@',
    '+export class Greeter {}',
    '+',
    'diff --git a/README-NOTES.md b/README-NOTES.md',
    'new file mode 100644',
    '--- /dev/null',
    '+++ b/README-NOTES.md',
    '@@ -0,0 +1,1 @@',
    '+notes',
  ].join('\n');

  test('splits a two-file patch into two single-file patches', () => {
    const parts = splitPatchByFile(twoFiles);
    expect(parts).toHaveLength(2);
    expect(parts[0]).toContain('src/greeter.ts');
    expect(parts[0]).not.toContain('README-NOTES.md');
    expect(parts[1]).toContain('README-NOTES.md');
    expect(parts[1]).not.toContain('greeter.ts');
  });

  test('every part contains exactly one file header, which is the renderer_s hard requirement', () => {
    for (const part of splitPatchByFile(twoFiles)) {
      expect(part.split('\n').filter((l) => l.startsWith('diff --git '))).toHaveLength(1);
    }
  });

  test('a single-file patch comes back as one part, unchanged in substance', () => {
    const one = 'diff --git a/a.ts b/a.ts\n--- a/a.ts\n+++ b/a.ts\n@@ -1 +1 @@\n-a\n+b';
    const parts = splitPatchByFile(one);
    expect(parts).toHaveLength(1);
    expect(parts[0]).toContain('@@ -1 +1 @@');
  });

  test('an empty or whitespace patch yields nothing to render', () => {
    expect(splitPatchByFile('')).toEqual([]);
    expect(splitPatchByFile('   \n  ')).toEqual([]);
  });

  test('drops preamble that belongs to no file', () => {
    const withPreamble = 'some stray text\ndiff --git a/a.ts b/a.ts\n@@ -1 +1 @@\n-a\n+b';
    const parts = splitPatchByFile(withPreamble);
    expect(parts).toHaveLength(1);
    expect(parts[0].startsWith('diff --git')).toBe(true);
  });

  test('a truncated patch cut mid-file still yields one renderable part', () => {
    // The per-turn diff is capped, so the tail can be sliced anywhere.
    const truncated = 'diff --git a/a.ts b/a.ts\n--- a/a.ts\n+++ b/a.ts\n@@ -1,900 +1,900 @@\n-a\n+b\n+partial';
    expect(splitPatchByFile(truncated)).toHaveLength(1);
  });

  test('a patch truncated before its first file header yields nothing rather than garbage', () => {
    expect(splitPatchByFile('index 1234567..89abcde 100644\nsome trailing bytes')).toEqual([]);
  });
});
