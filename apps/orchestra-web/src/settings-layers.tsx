// The two settings layers. Project settings apply to every member and only owners change them: how the project tracks
// work, and a summary of the lead, the repositories and the agent run limits. My preferences apply to one person: a
// default for each preference and, when wanted, another value in one project.
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { allows, PREFERENCE_DEFAULTS, TRACKING_MODES, type Preferences, type PreferenceKey, type Project, type TrackingMode } from "@orchestra/orchestra-contract";
import { Select } from "@orchestra/ui-session/components/ui/input.tsx";
import { ApiFailure, describe, type OrchestraApi } from "./api.ts";
import { DelayedPending, Problem } from "./pending.tsx";
import { dispatchSettingsQuery, leadSettingsQuery, reposQuery } from "./queries.ts";
import { keys } from "./query-keys.ts";
import { INBOX_NOTIFY_CHOICES, inboxNotifyChoice, PREFERENCE_TEXT, preferenceText } from "./preferences-model.ts";
import { usePreferences } from "./use-preferences.ts";
import { WORK_STATE_LABELS } from "./project-tabs.tsx";
import { trackingModeOf } from "./work-view-model.ts";

export const TRACKING_MODE_TEXT: Record<TrackingMode, { title: string; text: string }> = {
  threads: { title: "Threads only", text: "No work items. The lead and the threads hold the work." },
  simple: { title: "Simple issues", text: "Open and closed. No states, no board." },
  workflow: { title: "Workflow", text: "The work states and a board." },
};

/** Change how a project tracks work: the project shows the new mode at once and goes back on an error. */
export function useSetTrackingMode(api: OrchestraApi, projectId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (mode: TrackingMode) => api.setTrackingMode(projectId, mode),
    onMutate: async (trackingMode) => {
      await Promise.all([qc.cancelQueries({ queryKey: keys.project(projectId) }), qc.cancelQueries({ queryKey: keys.allProjects() })]);
      const detail = qc.getQueryData<Project>(keys.project(projectId));
      const lists = qc.getQueriesData<Project[]>({ queryKey: keys.allProjects() });
      if (detail) qc.setQueryData(keys.project(projectId), { ...detail, trackingMode });
      for (const [key, list] of lists) if (list) qc.setQueryData(key, list.map((project) => project.id === projectId ? { ...project, trackingMode } : project));
      return { detail, lists };
    },
    onError: (_error, _mode, saved) => {
      if (saved?.detail) qc.setQueryData(keys.project(projectId), saved.detail);
      for (const [key, list] of saved?.lists ?? []) qc.setQueryData(key, list);
    },
    onSuccess: (project) => qc.setQueryData(keys.project(projectId), project),
    onSettled: () => Promise.all([qc.invalidateQueries({ queryKey: keys.project(projectId) }), qc.invalidateQueries({ queryKey: keys.allProjects() })]),
  });
}

/** "How {project} tracks work": three choices; an owner of an active project changes it. */
export function TrackingModeSection({ api, project }: { api: OrchestraApi; project: Project }) {
  const setMode = useSetTrackingMode(api, project.id);
  const current = trackingModeOf(project);
  const editable = allows(project.role, "admin") && project.state === "active";
  const error = setMode.error
    ? setMode.error instanceof ApiFailure && setMode.error.status === 404
      ? "This Orchestra server cannot change the tracking mode yet."
      : describe(setMode.error)
    : null;
  return (
    <section className="flex flex-col gap-2" aria-labelledby="tracking-mode-title">
      <h3 id="tracking-mode-title" className="type-section-title">How {project.kind === "workspace" ? "your workspace" : project.name} tracks work</h3>
      <p className="text-xs text-muted-foreground">Each member sees the same items. Each member picks a list or a board view in My preferences.</p>
      <div role="radiogroup" aria-label="Tracking mode" className="grid gap-2 sm:grid-cols-3">
        {TRACKING_MODES.map((mode) => {
          const selected = mode === current;
          return <button key={mode} type="button" role="radio" aria-checked={selected} disabled={!editable || setMode.isPending}
            onClick={() => { if (!selected) setMode.mutate(mode); }}
            className={`flex flex-col gap-1 rounded-md border p-3 text-left disabled:cursor-default ${selected ? "border-foreground bg-accent/50" : "border-border hover:bg-accent/40"} ${!editable && !selected ? "opacity-60" : ""}`}>
            <span className="text-sm font-medium">{TRACKING_MODE_TEXT[mode].title}</span>
            <span className="text-xs text-muted-foreground">{TRACKING_MODE_TEXT[mode].text}</span>
          </button>;
        })}
      </div>
      {current === "workflow" && <div className="flex flex-wrap items-center gap-1.5 text-xs" aria-label="States">
        <span className="text-muted-foreground">States</span>
        {(["proposed", "ready", "in_work", "in_review", "done"] as const).map((state) => <span key={state} className="rounded border border-border px-1.5 py-px">{WORK_STATE_LABELS[state]}</span>)}
      </div>}
      {current === "simple" && <p className="text-xs text-muted-foreground">Done items show as closed and all others as open. The states stay, so a change back to Workflow keeps them.</p>}
      {!editable && <p className="text-xs text-muted-foreground">Only owners change this.</p>}
      <Problem message={error} />
    </section>
  );
}

/** The other project settings that the server has, in one grid; each is changed in its own section below. */
export function ProjectSettingsSummary({ api, project }: { api: OrchestraApi; project: Project }) {
  const canReadLead = allows(project.role, "write");
  const lead = useQuery({ ...leadSettingsQuery(api, project.id), enabled: canReadLead });
  const repos = useQuery({ ...reposQuery(api, project.id), enabled: project.kind !== "workspace" });
  const dispatch = useQuery({ ...dispatchSettingsQuery(api, project.id), enabled: allows(project.role, "admin") });
  const minutes = (ms: number) => `${Math.round(ms / 60_000)} min`;
  const rows: { label: string; value: string }[] = [
    { label: "Lead model", value: !canReadLead ? "Members see it" : lead.data ? lead.data.model ?? "Sand default" : lead.error ? "Not available" : "…" },
    { label: "Lead instructions", value: "The built-in lead prompt and the project memory (below)" },
    ...(project.kind === "workspace" ? [] : [{ label: "Repos", value: repos.data ? (repos.data.length === 0 ? "None" : repos.data.map((repo) => repo.repo).join(", ")) : repos.error ? "Not available" : "…" }]),
    {
      label: "Agent run limits",
      value: [
        lead.data ? `${lead.data.maxLive} live sessions, ${lead.data.dailyLimit} a day` : null,
        dispatch.data ? `${dispatch.data.cap} work sessions at once, ${dispatch.data.retryLimit} ${dispatch.data.retryLimit === 1 ? "retry" : "retries"}, start within ${minutes(dispatch.data.startLimitMs)}` : null,
      ].filter(Boolean).join("; ") || (canReadLead ? "…" : "Members see them"),
    },
  ];
  return (
    <dl className="grid gap-x-4 gap-y-2 rounded-md border border-border p-3 text-[13px] sm:grid-cols-[auto_1fr]">
      {rows.map((row) => <div key={row.label} className="contents">
        <dt className="text-muted-foreground">{row.label}</dt>
        <dd className="min-w-0 break-words">{row.value}</dd>
      </div>)}
    </dl>
  );
}

/** The rows of the My preferences table, in the order of the draft. */
const TABLE_KEYS = ["workView", "groupBy", "threadDetail", "density", "inboxNotify", "startPage"] as const satisfies readonly PreferenceKey[];
type TableKey = (typeof TABLE_KEYS)[number];

const choicesOf = (key: TableKey): { value: string; label: string }[] => key === "inboxNotify"
  ? INBOX_NOTIFY_CHOICES.map(({ value, label }) => ({ value, label }))
  : Object.entries((PREFERENCE_TEXT[key] as { values: Record<string, string> }).values).map(([value, label]) => ({ value, label }));

const valueOf = (key: TableKey, choice: string): Preferences[TableKey] => key === "inboxNotify"
  ? INBOX_NOTIFY_CHOICES.find((candidate) => candidate.value === choice)!.kinds
  : choice as Preferences[TableKey];

const choiceOf = (key: TableKey, value: Preferences[TableKey] | undefined): string => value === undefined ? ""
  : key === "inboxNotify" ? inboxNotifyChoice(value as string[]) ?? "" : String(value);

/**
 * "Preference | Default | {project}": the person's default of each preference, and the value in one project ("Default"
 * clears it). Only this person sees them.
 */
export function PreferencesTable({ api, project, projects, onProjectChange }: {
  api: OrchestraApi;
  /** The project of the third column, or null for no project column. */
  project: Pick<Project, "id" | "name" | "kind"> | null;
  /** With a list, the project column has a picker. */
  projects?: readonly Pick<Project, "id" | "name" | "kind">[];
  onProjectChange?: (projectId: string | null) => void;
}) {
  const personal = usePreferences(api, project?.id ?? null);
  const { document } = personal;
  const save = (key: TableKey, choice: string, projectId: string | null) => {
    void personal.save({ [key]: choice === "" ? null : valueOf(key, choice) }, projectId).catch(() => undefined);
  };
  const projectName = (candidate: Pick<Project, "name" | "kind">) => candidate.kind === "workspace" ? "Workspace" : candidate.name;
  const error = personal.error
    ? personal.error instanceof ApiFailure && personal.error.status === 404
      ? "This Orchestra server does not keep preferences yet: the built-in values apply."
      : describe(personal.error)
    : null;
  return (
    <section className="flex flex-col gap-2" aria-label="My preferences">
      <p className="text-xs text-muted-foreground">Only you see these. A project can have its own value; else the default applies.</p>
      <Problem message={error} />
      {personal.loading ? <DelayedPending label="Loading your preferences…" /> : <div className="overflow-x-auto">
        <table className="w-full min-w-[32rem] border-collapse text-[13px]">
          <thead>
            <tr className="border-b border-border text-left text-xs text-muted-foreground">
              <th scope="col" className="py-2 pr-3 font-medium">Preference</th>
              <th scope="col" className="py-2 pr-3 font-medium">Default</th>
              {(project || projects) && <th scope="col" className="py-2 font-medium">
                {projects && onProjectChange
                  ? <Select aria-label="Project of the third column" className="h-7 w-44 text-xs" value={project?.id ?? ""} onChange={(event) => onProjectChange(event.target.value || null)}>
                    <option value="">Pick a project</option>
                    {projects.map((candidate) => <option key={candidate.id} value={candidate.id}>{projectName(candidate)}</option>)}
                  </Select>
                  : project && projectName(project)}
              </th>}
            </tr>
          </thead>
          <tbody>
            {TABLE_KEYS.map((key) => {
              const label = key === "inboxNotify" ? "Inbox: notify me for" : PREFERENCE_TEXT[key].label;
              const choices = choicesOf(key);
              const defaultChoice = choiceOf(key, document.defaults[key] as Preferences[TableKey] | undefined);
              const builtIn = preferenceText(key, PREFERENCE_DEFAULTS[key]);
              const projectChoice = project ? choiceOf(key, document.projects[project.id]?.[key] as Preferences[TableKey] | undefined) : "";
              const defaultText = preferenceText(key, (document.defaults[key] ?? PREFERENCE_DEFAULTS[key]) as Preferences[TableKey]);
              return <tr key={key} className="border-b border-border/60">
                <th scope="row" className="py-2 pr-3 text-left font-normal">{label}</th>
                <td className="py-2 pr-3">
                  <Select aria-label={`${label}: default`} className="h-8 w-48" value={defaultChoice} onChange={(event) => save(key, event.target.value, null)}>
                    <option value="">{builtIn} (built-in)</option>
                    {choices.map((choice) => <option key={choice.value} value={choice.value}>{choice.label}</option>)}
                  </Select>
                </td>
                {(project || projects) && <td className="py-2">
                  {project && <Select aria-label={`${label}: ${projectName(project)}`} className="h-8 w-48" value={projectChoice} onChange={(event) => save(key, event.target.value, project.id)}>
                    <option value="">Default ({defaultText})</option>
                    {choices.map((choice) => <option key={choice.value} value={choice.value}>{choice.label}</option>)}
                  </Select>}
                </td>}
              </tr>;
            })}
          </tbody>
        </table>
      </div>}
      <p className="text-xs text-muted-foreground">Work view, group by and density apply on the Work page. The thread detail level, the start page and the Inbox choices are saved for those pages.</p>
    </section>
  );
}

/**
 * "Accessibility" in My preferences: focus rings, Subtle (built-in) or Strong. The person's default only: it applies on
 * every page, so it has no project value.
 */
export function AccessibilityPreferences({ api }: { api: OrchestraApi }) {
  const personal = usePreferences(api);
  const text = PREFERENCE_TEXT.focusRings;
  const chosen = personal.document.defaults.focusRings;
  return (
    <section className="flex flex-col gap-2" aria-labelledby="accessibility-title">
      <h3 id="accessibility-title" className="type-section-title">Accessibility</h3>
      <label className="flex flex-wrap items-center gap-x-6 gap-y-2 text-[13px]">
        <span className="flex flex-col">
          <span>{text.label}</span>
          <span className="text-xs text-muted-foreground">{text.hint}</span>
        </span>
        <Select aria-label={text.label} className="h-8 w-48" value={chosen ?? ""} disabled={personal.loading}
          onChange={(event) => void personal.save({ focusRings: event.target.value === "" ? null : event.target.value as Preferences["focusRings"] }, null).catch(() => undefined)}>
          <option value="">{text.values[PREFERENCE_DEFAULTS.focusRings]} (built-in)</option>
          {Object.entries(text.values).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </Select>
      </label>
    </section>
  );
}
