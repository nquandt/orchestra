import type { CancelableTuiOpStatus } from "./cancelable-tui-ops";

export type TuiCancelContext = {
  abort: () => void;
  status: CancelableTuiOpStatus | null;
};

export function isAbortError(err: unknown): boolean {
  return err instanceof DOMException && err.name === "AbortError";
}
