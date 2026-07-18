export type InputHistory = {
  /** Pushes a line into history (ignored if empty). */
  push: (value: string) => void;
  /** Resets navigation cursor to "latest" (so the next up shows latest entry). */
  reset: () => void;
  /** Returns previous entry or null if none. */
  up: () => string | null;
  /** Returns next entry or null if none (latest => null). */
  down: () => string | null;
  /** Snapshot of stored entries (oldest -> newest). */
  entries: () => string[];
};

export function createRingInputHistory(opts: { capacity: number }): InputHistory {
  const capacity = Math.max(1, opts.capacity);
  const entriesList: string[] = [];

  // Navigation cursor points at an index inside entriesList, or null meaning "latest".
  // When cursor is null, up() should return the newest entry.
  let cursor: number | null = null;

  function normalize(value: string): string {
    return value.trim();
  }

  return {
    push(value: string) {
      const v = normalize(value);
      if (!v) return;

      // Dedupe consecutive identical entries.
      const last = entriesList[entriesList.length - 1];
      if (last === v) {
        cursor = null;
        return;
      }

      entriesList.push(v);
      if (entriesList.length > capacity) entriesList.shift();
      cursor = null;
    },

    reset() {
      cursor = null;
    },

    up() {
      if (entriesList.length === 0) return null;
      if (cursor === null) cursor = entriesList.length - 1;
      else cursor = Math.max(0, cursor - 1);
      return entriesList[cursor] ?? null;
    },

    down() {
      if (entriesList.length === 0) return null;
      if (cursor === null) return null;

      const next = cursor + 1;
      if (next >= entriesList.length) {
        cursor = null; // latest
        return null;
      }

      cursor = next;
      return entriesList[cursor] ?? null;
    },

    entries() {
      return [...entriesList];
    },
  };
}

export function extractSeedHistoryFromTranscript(messages: Array<{ role: string; content: string }>): string[] {
  const result: string[] = [];
  for (const m of messages) {
    if (m.role !== "user") continue;
    const line = m.content.trim();
    if (!line) continue;
    if (line.startsWith("/")) continue;
    result.push(line);
  }
  return result;
}
