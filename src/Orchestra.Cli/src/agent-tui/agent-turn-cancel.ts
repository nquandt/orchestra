import type { TuiSession } from "./tui-commands.js";

// Placeholder for future phases. Phase 1 (TUI-only) cancels only slash operations.
export async function noopCancelTurn(_session: TuiSession): Promise<void> {
  // no-op
}
