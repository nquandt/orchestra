import { z } from "zod";

/**
 * The preferences of one person. Only that person sees and changes them. Each preference has a default, and a project
 * may have its own value; else the default applies, and with no default the built-in value (PREFERENCE_DEFAULTS).
 * The server keeps them in `person_preferences`; a value that is no longer valid is dropped when read.
 */

/** List or board on the Work page of a workflow project. */
export const WorkView = z.enum(["list", "board"]);
export type WorkView = z.infer<typeof WorkView>;

/** How the work list groups its items. */
export const WorkGroupBy = z.enum(["status", "priority", "none"]);
export type WorkGroupBy = z.infer<typeof WorkGroupBy>;

export const Density = z.enum(["comfortable", "compact"]);
export type Density = z.infer<typeof Density>;

/** How much of a thread the thread page shows. */
export const ThreadDetail = z.enum(["compact", "detailed", "verbose"]);
export type ThreadDetail = z.infer<typeof ThreadDetail>;

/** The page that opens first: a new thread, or the overview. */
export const StartPage = z.enum(["new-thread", "overview"]);
export type StartPage = z.infer<typeof StartPage>;

/** What the Inbox notifies about. */
export const InboxNotifyKind = z.enum(["questions", "approvals", "reviews", "failed-runs"]);
export type InboxNotifyKind = z.infer<typeof InboxNotifyKind>;

/**
 * How focused controls show (an accessibility setting). "subtle": a text field's box brightens its border and a button,
 * link or row shows a ring on keyboard focus only. "strong": every focused control, text fields included, shows a clear
 * 2 px ring with an offset. The web app applies the person's default, not a project value.
 */
export const FocusRings = z.enum(["subtle", "strong"]);
export type FocusRings = z.infer<typeof FocusRings>;

/** Each preference and its values. */
export const PREFERENCE_SCHEMAS = {
  workView: WorkView,
  groupBy: WorkGroupBy,
  density: Density,
  threadDetail: ThreadDetail,
  startPage: StartPage,
  inboxNotify: z.array(InboxNotifyKind).max(4).refine((kinds) => new Set(kinds).size === kinds.length, "a kind is twice in the list"),
  /** The Work board: show the cancelled column. */
  showCancelled: z.boolean(),
  /** The Work board: show done items older than seven days. */
  showOlderDone: z.boolean(),
  focusRings: FocusRings,
} as const;

export type PreferenceKey = keyof typeof PREFERENCE_SCHEMAS;
export const PREFERENCE_KEYS = Object.keys(PREFERENCE_SCHEMAS) as PreferenceKey[];

export const Preferences = z.object(PREFERENCE_SCHEMAS);
export type Preferences = z.infer<typeof Preferences>;

/** Some preferences: the ones a person set. */
export const PreferenceValues = Preferences.partial();
export type PreferenceValues = z.infer<typeof PreferenceValues>;

/** The built-in values: they apply when a person set neither a default nor a project value. */
export const PREFERENCE_DEFAULTS: Preferences = {
  workView: "list",
  groupBy: "status",
  density: "comfortable",
  threadDetail: "detailed",
  startPage: "new-thread",
  inboxNotify: ["questions", "approvals", "reviews"],
  showCancelled: false,
  showOlderDone: false,
  focusRings: "subtle",
};

/** `GET /v1/me/preferences`: the defaults of the caller and the values per project (only projects the caller still sees). */
export const PreferenceDocument = z.object({
  defaults: PreferenceValues,
  projects: z.record(z.string(), PreferenceValues),
});
export type PreferenceDocument = z.infer<typeof PreferenceDocument>;

/**
 * `PUT /v1/me/preferences`: set or clear values. projectId null or missing: the defaults; else the values of that project.
 * A null value clears the value (then the default applies). Keys that are not sent do not change.
 */
export const SetPreferencesBody = z.strictObject({
  projectId: z.string().min(1).max(200).nullable().optional(),
  values: z.strictObject(
    Object.fromEntries(PREFERENCE_KEYS.map((key) => [key, PREFERENCE_SCHEMAS[key].nullable().optional()])) as {
      [K in PreferenceKey]: z.ZodOptional<z.ZodNullable<(typeof PREFERENCE_SCHEMAS)[K]>>;
    },
  ),
});
export type SetPreferencesBody = z.infer<typeof SetPreferencesBody>;

/** One valid value of a key, or undefined. */
export function preferenceValue<K extends PreferenceKey>(key: K, value: unknown): Preferences[K] | undefined {
  const parsed = PREFERENCE_SCHEMAS[key].safeParse(value);
  return parsed.success ? (parsed.data as Preferences[K]) : undefined;
}

/** Only the known keys with valid values. */
export function validPreferences(values: Record<string, unknown> | null | undefined): PreferenceValues {
  const out: Record<string, unknown> = {};
  if (!values || typeof values !== "object") return out;
  for (const key of PREFERENCE_KEYS) {
    const value = preferenceValue(key, values[key]);
    if (value !== undefined) out[key] = value;
  }
  return out as PreferenceValues;
}

/** Where a resolved value came from. */
export type PreferenceSource = "project" | "default" | "built-in";

/** The values that apply in one project (or with no project, the defaults): project value, else default, else built-in. */
export function resolvePreferences(document: PreferenceDocument | null | undefined, projectId?: string | null): Preferences {
  const defaults = validPreferences(document?.defaults);
  const project = projectId ? validPreferences(document?.projects?.[projectId]) : {};
  return { ...PREFERENCE_DEFAULTS, ...defaults, ...project };
}

/** The source of one resolved value. */
export function preferenceSource(document: PreferenceDocument | null | undefined, key: PreferenceKey, projectId?: string | null): PreferenceSource {
  if (projectId && preferenceValue(key, document?.projects?.[projectId]?.[key]) !== undefined) return "project";
  if (preferenceValue(key, document?.defaults?.[key]) !== undefined) return "default";
  return "built-in";
}
