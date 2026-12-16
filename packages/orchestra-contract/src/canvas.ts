import { z } from "zod";
import { WorkState } from "./work.ts";
import { parseCanvasMarkup } from "./canvas-markup.ts";

/**
 * Overview canvases (docs/design/overview-canvases.md): a document with markup, an optional script and the data sets
 * that it reads. The service keeps them (personal canvases, project templates, versions); the web app runs them in a
 * sandboxed frame.
 */

export const CANVAS_KIND = "orchestra.canvas";
export const CANVAS_VERSION = 1;
/** The largest canvas document: 64 KiB of UTF-8 JSON (the whole document, markup and script included). */
export const CANVAS_MAX_BYTES = 64 * 1024;
/** Each person keeps at most this many canvases for each project. */
export const CANVAS_PERSONAL_LIMIT = 3;
/** A project keeps at most this many templates. */
export const CANVAS_TEMPLATE_LIMIT = 20;
/** The versions that the service keeps for each canvas; an older version is removed. */
export const CANVAS_VERSIONS_KEPT = 50;
/** The state store of one person and one canvas (`state.save`): at most 32 keys, each value at most 4 KiB of JSON. */
export const CANVAS_STATE_KEYS = 32;
export const CANVAS_STATE_VALUE_BYTES = 4 * 1024;

const utf8Bytes = (value: string): number => new TextEncoder().encode(value).length;

// ---------------------------------------------------------------- queries

/** The read-only data sets that a canvas can ask for. The host runs each one with the rights of the viewer. */
export const CANVAS_QUERY_NAMES = [
  "workItems",
  "workItemHistory",
  "threads",
  "agentRuns",
  "pullRequests",
  "inbox",
  "repoHealth",
  "memoryNotes",
  "metrics.completedByAgent",
] as const;
export const CanvasQueryName = z.enum(CANVAS_QUERY_NAMES);
export type CanvasQueryName = z.infer<typeof CanvasQueryName>;

const Days = (fallback: number, max: number) => z.number().int().min(1).max(max).default(fallback);
const Limit = (fallback: number, max: number) => z.number().int().min(1).max(max).default(fallback);

/** The parameters of each query. Strict: a canvas cannot name a project or a person; the host gives the page's project. */
export const CANVAS_QUERY_PARAMS = {
  workItems: z.strictObject({
    state: z.union([WorkState, z.array(WorkState).max(6)]).optional(),
    search: z.string().max(100).optional(),
    limit: Limit(50, 200),
  }),
  workItemHistory: z.strictObject({ days: Days(42, 182) }),
  threads: z.strictObject({
    who: z.enum(["mine", "all"]).default("mine"),
    state: z.enum(["open", "archived", "all"]).default("open"),
    limit: Limit(20, 100),
  }),
  agentRuns: z.strictObject({ days: Days(14, 90), state: z.enum(["running", "ended", "all"]).default("all"), limit: Limit(50, 200) }),
  pullRequests: z.strictObject({ limit: Limit(50, 200) }),
  inbox: z.strictObject({}),
  repoHealth: z.strictObject({}),
  memoryNotes: z.strictObject({ limit: Limit(10, 50) }),
  "metrics.completedByAgent": z.strictObject({ days: Days(42, 182), bucket: z.enum(["day", "week"]).default("week") }),
} satisfies Record<CanvasQueryName, z.ZodType>;

/** `GET /v1/projects/{id}/work-history?days=`: the state changes of the project's work items in the last days. */
export const WorkHistoryQuery = z.object({ days: z.coerce.number().int().min(1).max(182).default(42) });
export const WorkHistoryEntry = z.object({
  itemId: z.string(),
  title: z.string(),
  from: WorkState.nullable(),
  to: WorkState,
  cause: z.string(),
  actor: z.string(),
  at: z.string().datetime(),
});
export type WorkHistoryEntry = z.infer<typeof WorkHistoryEntry>;
/** `truncated`: the project had more than 5000 changes in the range; the newest 5000 are in `items`, oldest first. */
export const WorkHistory = z.object({ from: z.string().datetime(), to: z.string().datetime(), items: z.array(WorkHistoryEntry), truncated: z.boolean() });
export type WorkHistory = z.infer<typeof WorkHistory>;

/**
 * `GET /v1/projects/{id}/metrics/completed-by-agent?days=&bucket=`: the work items that an agent session submitted for
 * review (a move to `in_review` with the cause `submitted`), counted by day or by week (weeks start on Monday, UTC).
 */
export const CompletedByAgentQuery = z.object({
  days: z.coerce.number().int().min(1).max(182).default(42),
  bucket: z.enum(["day", "week"]).default("week"),
});
export const CompletedByAgent = z.object({
  from: z.string().datetime(),
  to: z.string().datetime(),
  bucket: z.enum(["day", "week"]),
  buckets: z.array(z.object({ start: z.string(), count: z.number().int().nonnegative() })),
  total: z.number().int().nonnegative(),
});
export type CompletedByAgent = z.infer<typeof CompletedByAgent>;

// ---------------------------------------------------------------- the document

export const CanvasDocument = z.strictObject({
  kind: z.literal(CANVAS_KIND),
  version: z.literal(CANVAS_VERSION),
  name: z.string().trim().min(1, "the name is empty").max(80, "the name has more than 80 characters"),
  description: z.string().max(500).optional(),
  markup: z.string().min(1, "the markup is empty"),
  script: z.string().optional(),
  needs: z.array(CanvasQueryName).max(CANVAS_QUERY_NAMES.length).default([])
    .refine((needs) => new Set(needs).size === needs.length, "needs has a name twice"),
});
export type CanvasDocument = z.infer<typeof CanvasDocument>;

export type CanvasValidation = { ok: true; document: CanvasDocument } | { ok: false; errors: string[] };

/** A line of the script that imports or exports, other than the one `export default`. */
const MODULE_LINE = /^\s*(import\b|export\b)/gm;
const EXPORT_DEFAULT = /^\s*export\s+default\b/gm;

/** The problems of a script: it must have one `export default` and no other import or export (it runs as a plain script). */
export function scriptProblems(script: string): string[] {
  const problems: string[] = [];
  const defaults = script.match(EXPORT_DEFAULT)?.length ?? 0;
  const moduleLines = script.match(MODULE_LINE)?.length ?? 0;
  if (defaults !== 1) problems.push("the script must have one line that starts with export default");
  if (moduleLines > defaults) problems.push("the script cannot import or export anything else: it runs alone in the frame");
  return problems;
}

/**
 * Check a canvas document: its size (at most 64 KiB of JSON), its fields, its markup (the tags, the holes, the
 * actions) and the shape of its script. The service checks each document that it stores; the code view checks as the
 * person types.
 */
export function validateCanvas(value: unknown): CanvasValidation {
  let size: number;
  try {
    size = utf8Bytes(JSON.stringify(value) ?? "");
  } catch {
    return { ok: false, errors: ["the canvas is not JSON"] };
  }
  if (size > CANVAS_MAX_BYTES) return { ok: false, errors: [`the canvas has ${size} bytes; the limit is ${CANVAS_MAX_BYTES} (64 KiB)`] };
  const parsed = CanvasDocument.safeParse(value);
  if (!parsed.success) {
    return { ok: false, errors: parsed.error.issues.map((issue) => (issue.path.length ? `${issue.path.join(".")}: ${issue.message}` : issue.message)) };
  }
  const errors: string[] = [];
  const markup = parseCanvasMarkup(parsed.data.markup);
  if (!markup.ok) errors.push(...markup.errors.map((error) => `markup ${error}`));
  if (parsed.data.script !== undefined && parsed.data.script.trim() !== "") {
    errors.push(...scriptProblems(parsed.data.script).map((problem) => `script: ${problem}`));
  }
  return errors.length ? { ok: false, errors } : { ok: true, document: parsed.data };
}

// ---------------------------------------------------------------- the API

export const CANVAS_SCOPES = ["personal", "template"] as const;
export const CanvasScope = z.enum(CANVAS_SCOPES);
export type CanvasScope = z.infer<typeof CanvasScope>;

/** Where the code of a version came from: the code view, an imported file, or a copy of a template. */
export const CANVAS_SOURCES = ["editor", "import", "template"] as const;
export const CanvasSource = z.enum(CANVAS_SOURCES);
export type CanvasSource = z.infer<typeof CanvasSource>;

export const CanvasSummary = z.object({
  id: z.string(),
  projectId: z.string(),
  scope: CanvasScope,
  /** Personal: the person. Template: the owner who published it. */
  ownerId: z.string(),
  name: z.string(),
  version: z.number().int().positive(),
  /** The person who wrote the code of this version (for a copy of a template: the author of the template). */
  authorId: z.string(),
  source: CanvasSource,
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});
export type CanvasSummary = z.infer<typeof CanvasSummary>;

/**
 * A canvas with its document. `trusted`: the viewer may run it without a question. False when the code of this version
 * is from another person, or from an imported file, and the viewer has not said "Run" for this version
 * (`POST .../trust`).
 */
export const Canvas = CanvasSummary.extend({ document: CanvasDocument, trusted: z.boolean() });
export type Canvas = z.infer<typeof Canvas>;

export const CanvasChoice = z.object({ defaultCanvasId: z.string().nullable(), templateId: z.string().nullable() });
export type CanvasChoice = z.infer<typeof CanvasChoice>;

/** `GET /v1/projects/{id}/canvases`. `templates` without their documents (`GET .../canvases/{cid}` gives one). */
export const CanvasList = z.object({
  personal: z.array(Canvas),
  templates: z.array(CanvasSummary),
  choice: CanvasChoice,
  projectDefaultTemplateId: z.string().nullable(),
  limits: z.object({ personal: z.number().int(), templates: z.number().int(), bytes: z.number().int() }),
});
export type CanvasList = z.infer<typeof CanvasList>;

/** `document` is checked with `validateCanvas` (400 `invalid_input` with each problem). */
export const CreateCanvasBody = z.strictObject({
  document: z.unknown().optional(),
  source: z.enum(["editor", "import"]).default("editor"),
  /** Makes a retry give the same canvas (one for each person, project and client id). */
  clientId: z.string().trim().min(1).max(128).optional(),
  /** Copy a template of the project: no document; the copy keeps the author of the template. */
  fromTemplateId: z.string().min(1).max(128).optional(),
});
export type CreateCanvasBody = z.input<typeof CreateCanvasBody>;

export const UpdateCanvasBody = z.strictObject({
  document: z.unknown().refine((value) => value !== undefined, "document is required"),
  expectedVersion: z.number().int().positive(),
  source: z.enum(["editor", "import"]).default("editor"),
});
export type UpdateCanvasBody = z.input<typeof UpdateCanvasBody>;

export const CanvasChoiceBody = z.strictObject({
  defaultCanvasId: z.string().min(1).max(128).nullable(),
  templateId: z.string().min(1).max(128).nullable(),
});
export type CanvasChoiceBody = z.infer<typeof CanvasChoiceBody>;

export const ProjectDefaultCanvasBody = z.strictObject({ templateId: z.string().min(1).max(128).nullable() });
export type ProjectDefaultCanvasBody = z.infer<typeof ProjectDefaultCanvasBody>;

export const CanvasTrustBody = z.strictObject({ version: z.number().int().positive() });
export type CanvasTrustBody = z.infer<typeof CanvasTrustBody>;

export const CanvasVersion = z.object({
  version: z.number().int().positive(),
  name: z.string(),
  authorId: z.string(),
  source: CanvasSource,
  createdAt: z.string().datetime(),
});
export type CanvasVersion = z.infer<typeof CanvasVersion>;
export const CanvasVersionList = z.object({ items: z.array(CanvasVersion) });
export type CanvasVersionList = z.infer<typeof CanvasVersionList>;
export const CanvasVersionDetail = CanvasVersion.extend({ document: CanvasDocument });
export type CanvasVersionDetail = z.infer<typeof CanvasVersionDetail>;

/** The id of the built-in canvas in the state routes (it has no stored row). */
export const BUILTIN_CANVAS_ID = "builtin";

/** A key of the state store: 1 to 64 letters, digits, `_`, `-` or `.`. */
export const CanvasStateKey = z.string().regex(/^[A-Za-z0-9_.-]{1,64}$/, "a state key is 1 to 64 letters, digits, _ . or -");
export const CanvasStateBody = z.strictObject({ value: z.json() }).refine(
  (body) => utf8Bytes(JSON.stringify(body.value) ?? "null") <= CANVAS_STATE_VALUE_BYTES,
  `a state value is at most ${CANVAS_STATE_VALUE_BYTES} bytes of JSON`,
);
export type CanvasStateBody = z.infer<typeof CanvasStateBody>;
export const CanvasState = z.object({ values: z.record(z.string(), z.json()) });
export type CanvasState = z.infer<typeof CanvasState>;

/** `POST .../canvases/{cid}/publish`: a new template, or the next version of the template `templateId`. */
export const CanvasPublishBody = z.strictObject({ templateId: z.string().min(1).max(128).optional() });
export type CanvasPublishBody = z.infer<typeof CanvasPublishBody>;

// ---------------------------------------------------------------- the bridge of a canvas frame (apps/orchestra-web/src/canvas)

const PAGES = ["overview", "threads", "work", "settings", "inbox", "new-thread"] as const;
/** A page of Orchestra that a canvas may open (`navigate`), always in the project of the page. */
export const CanvasNavigateTarget = z.union([
  z.enum(PAGES),
  z.strictObject({ workItem: z.string().min(1).max(200) }),
  z.strictObject({ thread: z.string().min(1).max(200) }),
  z.strictObject({ page: z.enum(PAGES) }),
]);
export type CanvasNavigateTarget = z.infer<typeof CanvasNavigateTarget>;
/** `askLead(prompt, { panel })`: the host asks the person, then opens a thread with the prompt. */
export const CanvasAskLeadArgs = z.tuple([z.string().trim().min(1).max(4000), z.strictObject({ panel: z.boolean().optional() }).optional()]);
/** `createWorkItem(fields)`: the host opens the new work item dialog with the fields; the person clicks Create. */
export const CanvasCreateWorkItemArgs = z.tuple([z.strictObject({ title: z.string().max(200).optional(), description: z.string().max(8000).optional() })]);
/** `state.save(key, value)`. */
export const CanvasSaveStateArgs = z.tuple([CanvasStateKey, z.json()]).refine(
  ([, value]) => utf8Bytes(JSON.stringify(value) ?? "null") <= CANVAS_STATE_VALUE_BYTES,
  `a state value is at most ${CANVAS_STATE_VALUE_BYTES} bytes of JSON`,
);
