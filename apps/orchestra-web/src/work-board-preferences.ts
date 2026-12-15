export interface WorkBoardPreferences {
  showCancelled: boolean;
  showOlderDone: boolean;
}

const EMPTY: WorkBoardPreferences = { showCancelled: false, showOlderDone: false };
const KEY = "orchestra.work-board.";

export function readWorkBoardPreferences(personId: string): WorkBoardPreferences {
  try {
    const value = window.localStorage.getItem(`${KEY}${personId}`);
    if (!value) return EMPTY;
    const parsed: unknown = JSON.parse(value);
    if (!parsed || typeof parsed !== "object") return EMPTY;
    const options = parsed as Record<string, unknown>;
    return {
      showCancelled: options.showCancelled === true,
      showOlderDone: options.showOlderDone === true,
    };
  } catch {
    return EMPTY;
  }
}

export function writeWorkBoardPreferences(personId: string, preferences: WorkBoardPreferences): void {
  try {
    window.localStorage.setItem(`${KEY}${personId}`, JSON.stringify(preferences));
  } catch {
    // Storage can be disabled.
  }
}
