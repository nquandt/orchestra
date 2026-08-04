/**
 * Split a multi-file patch into one patch per file.
 *
 * `PatchDiff` throws — not renders an error, *throws* — when handed a patch
 * containing more than one file: "Provided patch must contain exactly 1 file
 * diff". A turn that touches two files is completely ordinary, so passing the
 * whole `fs_changes` diff straight in took down the entire session page,
 * transcript and all. It survived review and the first live test only because
 * that turn happened to change exactly one file.
 */
export function splitPatchByFile(patch: string): string[] {
  if (!patch.trim()) return [];
  const lines = patch.split('\n');
  const chunks: string[] = [];
  let current: string[] = [];
  for (const line of lines) {
    if (line.startsWith('diff --git ')) {
      if (current.length) chunks.push(current.join('\n'));
      current = [line];
    } else if (current.length) {
      current.push(line);
    }
    // Anything before the first `diff --git` is preamble and belongs to no file.
  }
  if (current.length) chunks.push(current.join('\n'));
  return chunks.map((c) => c.trim()).filter(Boolean);
}

