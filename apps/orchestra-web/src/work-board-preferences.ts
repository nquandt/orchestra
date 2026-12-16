// The Work board options of earlier versions (show cancelled, show older done) were kept in this browser only. They now
// are person preferences on the server (use-preferences.ts); the board moves an old value there once, then drops it.
import type { PreferenceDocument, Preferences } from "@orchestra/orchestra-contract";

export type WorkBoardPreferences = Pick<Preferences, "showCancelled" | "showOlderDone">;

const KEY = "orchestra.work-board.";

/** The old options of one person in this browser, or null when there are none. */
export function readLegacyWorkBoardPreferences(personId: string, storage: Pick<Storage, "getItem"> | null = safeStorage()): WorkBoardPreferences | null {
  try {
    const value = storage?.getItem(`${KEY}${personId}`);
    if (!value) return null;
    const parsed: unknown = JSON.parse(value);
    if (!parsed || typeof parsed !== "object") return null;
    const options = parsed as Record<string, unknown>;
    return { showCancelled: options.showCancelled === true, showOlderDone: options.showOlderDone === true };
  } catch {
    return null;
  }
}

export function dropLegacyWorkBoardPreferences(personId: string, storage: Pick<Storage, "removeItem"> | null = safeStorage()): void {
  try {
    storage?.removeItem(`${KEY}${personId}`);
  } catch {
    // Storage can be disabled.
  }
}

/**
 * The values to move to the person's defaults: an old option that is on, when the person has no default for it yet.
 * Off is the built-in value, so it needs no move.
 */
export function legacyValuesToMove(legacy: WorkBoardPreferences | null, document: PreferenceDocument): Partial<WorkBoardPreferences> {
  const values: Partial<WorkBoardPreferences> = {};
  if (!legacy) return values;
  if (legacy.showCancelled && document.defaults.showCancelled === undefined) values.showCancelled = true;
  if (legacy.showOlderDone && document.defaults.showOlderDone === undefined) values.showOlderDone = true;
  return values;
}

function safeStorage(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}
