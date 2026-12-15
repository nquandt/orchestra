// What a page shows while its data loads: nothing for the first 300 ms (a cached page or a fast answer never shows a
// loading state), then the loading line.
import { useEffect, useState } from "react";
import type { UseQueryResult } from "@tanstack/react-query";
import { ErrorState, LoadingState } from "@orchestra/ui-session/components/app-state.tsx";
import { describe } from "./api.ts";

export const PENDING_DELAY_MS = 300;

export function DelayedPending({ label, className }: { label: string; className?: string }) {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    const timer = window.setTimeout(() => setShown(true), PENDING_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, []);
  return shown ? <LoadingState label={label} className={className} /> : <span className="sr-only" role="status">{label}</span>;
}

/**
 * A query result as the pages read it: the data (null until it comes), and an error only when there is no data to
 * show (a failed background read keeps the cached data on the page).
 */
export function loaded<T>(result: UseQueryResult<T>): { value: T | null; error: string | null; known: boolean } {
  const value = result.data === undefined ? null : result.data;
  return { value, error: result.error && result.data === undefined ? describe(result.error) : null, known: result.data !== undefined || result.isError };
}

export function Problem({ message }: { message: string | null }) {
  return message ? <ErrorState>{message}</ErrorState> : null;
}
