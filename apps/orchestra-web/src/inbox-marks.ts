// The person's Inbox marks in local storage: the dismissed (Done) and the snoozed entries. The Inbox page and the
// sidebar count read the same store, so a Done or a Snooze changes the count at once (also in another tab).
import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import {
  hiddenNeedsYouKeys,
  NEEDS_YOU_DISMISSED_PREFIX,
  NEEDS_YOU_SNOOZED_PREFIX,
  nextSnoozeEnd,
  parseDismissedNeedsYou,
  parseSnoozedNeedsYou,
  serializeSnoozedNeedsYou,
} from "./needs-you-model.ts";

export interface InboxMarks {
  dismissed: ReadonlySet<string>;
  snoozed: ReadonlyMap<string, number>;
}

const listeners = new Set<() => void>();
const snapshots = new Map<string, { dismissedText: string | null; snoozedText: string | null; marks: InboxMarks }>();
const EMPTY: InboxMarks = { dismissed: new Set(), snoozed: new Map() };

function readText(key: string): string | null {
  try { return window.localStorage.getItem(key); } catch { return null; }
}

function writeText(key: string, value: string): void {
  try { window.localStorage.setItem(key, value); } catch { /* Storage can be disabled. */ }
}

/** The marks of a person; the same object while the stored text does not change (useSyncExternalStore needs it). */
export function readInboxMarks(personId: string): InboxMarks {
  if (typeof window === "undefined") return EMPTY;
  const dismissedText = readText(`${NEEDS_YOU_DISMISSED_PREFIX}${personId}`);
  const snoozedText = readText(`${NEEDS_YOU_SNOOZED_PREFIX}${personId}`);
  const cached = snapshots.get(personId);
  if (cached && cached.dismissedText === dismissedText && cached.snoozedText === snoozedText) return cached.marks;
  const marks = { dismissed: parseDismissedNeedsYou(dismissedText), snoozed: parseSnoozedNeedsYou(snoozedText) };
  snapshots.set(personId, { dismissedText, snoozedText, marks });
  return marks;
}

function notify(): void {
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  // Another tab changed the storage.
  const onStorage = (event: StorageEvent) => {
    if (event.key === null || event.key.startsWith(NEEDS_YOU_DISMISSED_PREFIX) || event.key.startsWith(NEEDS_YOU_SNOOZED_PREFIX)) listener();
  };
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", onStorage);
  };
}

/** The marks after Done of `keys`: the keys are dismissed, and a snooze of them ends. */
export function marksAfterDismiss(marks: InboxMarks, keys: string | readonly string[]): InboxMarks {
  const list = typeof keys === "string" ? [keys] : keys;
  const snoozed = new Map(marks.snoozed);
  for (const key of list) snoozed.delete(key);
  return { dismissed: new Set([...marks.dismissed, ...list]), snoozed };
}

/** The marks after Snooze of `keys` until `until` (ms). */
export function marksAfterSnooze(marks: InboxMarks, keys: string | readonly string[], until: number): InboxMarks {
  const snoozed = new Map(marks.snoozed);
  for (const key of typeof keys === "string" ? [keys] : keys) snoozed.set(key, until);
  return { dismissed: marks.dismissed, snoozed };
}

/**
 * Done: the entry leaves the Inbox for good (a snooze of it ends). `keys`: the entry's `markKeys` (a card, an update,
 * or a subject at its newest event, which comes back with a newer event).
 */
export function dismissInboxEntry(personId: string, keys: string | readonly string[]): void {
  const current = readInboxMarks(personId);
  const next = marksAfterDismiss(current, keys);
  writeText(`${NEEDS_YOU_DISMISSED_PREFIX}${personId}`, JSON.stringify([...next.dismissed]));
  if (next.snoozed.size !== current.snoozed.size) writeText(`${NEEDS_YOU_SNOOZED_PREFIX}${personId}`, serializeSnoozedNeedsYou(next.snoozed, Date.now()));
  notify();
}

/** Snooze: the entry leaves the Inbox until `until` (ms), then comes back. */
export function snoozeInboxEntry(personId: string, keys: string | readonly string[], until: number): void {
  const next = marksAfterSnooze(readInboxMarks(personId), keys, until);
  writeText(`${NEEDS_YOU_SNOOZED_PREFIX}${personId}`, serializeSnoozedNeedsYou(next.snoozed, Date.now()));
  notify();
}

/** The person's marks and the keys hidden now. Renders again when a mark changes and when a snooze ends. */
export function useInboxMarks(personId: string): InboxMarks & { hidden: ReadonlySet<string> } {
  const marks = useSyncExternalStore(subscribe, () => readInboxMarks(personId), () => EMPTY);
  const [now, setNow] = useState(() => Date.now());
  // A change of the marks takes the current time, so that a new snooze hides its entry at once.
  useEffect(() => { setNow(Date.now()); }, [marks]);
  const nextEnd = nextSnoozeEnd(marks.snoozed, now);
  useEffect(() => {
    if (nextEnd === null) return;
    // setTimeout holds at most 2^31 - 1 ms (about 24 days); a later end sets a new timer then.
    const timer = window.setTimeout(() => setNow(Date.now()), Math.min(Math.max(0, nextEnd - Date.now()) + 50, 2_147_483_647));
    return () => window.clearTimeout(timer);
  }, [nextEnd]);
  const hidden = useMemo(() => hiddenNeedsYouKeys(marks.dismissed, marks.snoozed, now), [marks, now]);
  return { ...marks, hidden };
}
