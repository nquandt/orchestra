// The person's preferences in the web app: the server keeps them (`GET`/`PUT /v1/me/preferences`); these are the pure
// parts (resolve a value, apply a change at once before the server answers). The hook is in use-preferences.ts.
import {
  PREFERENCE_KEYS,
  type PreferenceDocument,
  type PreferenceKey,
  type Preferences,
  type PreferenceValues,
  type SetPreferencesBody,
} from "@orchestra/orchestra-contract";

export const EMPTY_PREFERENCES: PreferenceDocument = { defaults: {}, projects: {} };

/** The document with one change applied: the same rules as the server (null clears a value; a project with no values goes). */
export function applyPreferenceChange(document: PreferenceDocument, change: SetPreferencesBody): PreferenceDocument {
  const apply = (current: PreferenceValues | undefined): PreferenceValues => {
    const next: Record<string, unknown> = { ...current };
    for (const key of PREFERENCE_KEYS) {
      if (!(key in change.values)) continue;
      const value = change.values[key];
      if (value === undefined) continue;
      if (value === null) delete next[key];
      else next[key] = value;
    }
    return next as PreferenceValues;
  };
  if (!change.projectId) return { ...document, defaults: apply(document.defaults) };
  const values = apply(document.projects[change.projectId]);
  const projects = { ...document.projects };
  if (Object.keys(values).length === 0) delete projects[change.projectId];
  else projects[change.projectId] = values;
  return { ...document, projects };
}

/** The words of each preference and its values, for the My preferences table. */
export const PREFERENCE_TEXT: { [K in Exclude<PreferenceKey, "showCancelled" | "showOlderDone" | "inboxNotify">]: { label: string; hint: string; values: Record<Preferences[K], string> } } = {
  workView: { label: "Work view", hint: "In a Workflow project. Simple issues is always a list.", values: { list: "List", board: "Board" } },
  groupBy: { label: "Group by", hint: "How the Work list groups its items.", values: { status: "Status", priority: "Priority", none: "No groups" } },
  threadDetail: { label: "Thread detail level", hint: "How much of a thread shows.", values: { compact: "Compact", detailed: "Detailed", verbose: "Verbose" } },
  density: { label: "Density", hint: "Rows and cards.", values: { comfortable: "Comfortable", compact: "Compact" } },
  startPage: { label: "Start page", hint: "The page that opens first.", values: { "new-thread": "New thread", overview: "Overview" } },
  focusRings: { label: "Focus rings", hint: "Strong: a clear ring on every focused control, text fields included.", values: { subtle: "Subtle", strong: "Strong" } },
};

/** The value of the focus-rings attribute on the document root: the person's default (a project value does not apply). */
export function focusRingsOf(document: Pick<PreferenceDocument, "defaults">): Preferences["focusRings"] {
  return document.defaults.focusRings === "strong" ? "strong" : "subtle";
}

/** The Inbox choices (as in the draft): questions, approvals and reviews by default, and failed runs on request. */
export const INBOX_NOTIFY_CHOICES: { value: string; label: string; kinds: Preferences["inboxNotify"] }[] = [
  { value: "default", label: "Questions, approvals, reviews", kinds: ["questions", "approvals", "reviews"] },
  { value: "failed", label: "Also failed runs", kinds: ["questions", "approvals", "reviews", "failed-runs"] },
];

/** The Inbox choice of a list of kinds, or null when it is another set. */
export function inboxNotifyChoice(kinds: readonly string[]): string | null {
  const same = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((kind) => b.includes(kind));
  return INBOX_NOTIFY_CHOICES.find((choice) => same(choice.kinds, kinds))?.value ?? null;
}

/** The words of a resolved value. */
export function preferenceText(key: PreferenceKey, value: Preferences[PreferenceKey]): string {
  if (key === "inboxNotify") {
    const choice = INBOX_NOTIFY_CHOICES.find((candidate) => candidate.value === inboxNotifyChoice(value as string[]));
    return choice?.label ?? (value as string[]).join(", ");
  }
  if (key === "showCancelled" || key === "showOlderDone") return value ? "Shown" : "Hidden";
  const text = PREFERENCE_TEXT[key] as { values: Record<string, string> };
  return text.values[value as string] ?? String(value);
}
