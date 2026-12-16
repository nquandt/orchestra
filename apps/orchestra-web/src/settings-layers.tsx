// Project controls and the person's preferences, backed by Orchestra's project and preference APIs.
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Columns3, List } from "lucide-react";
import { allows, PREFERENCE_DEFAULTS, TRACKING_MODES, type Preferences, type PreferenceKey, type Project, type SetPreferencesBody, type TrackingMode } from "@orchestra/orchestra-contract";
import type { ReactNode } from "react";
import { ModelSelect } from "@orchestra/ui-session/components/model-select.tsx";
import { SegmentedGroup } from "@orchestra/ui-session/components/ui/segmented-group.tsx";
import { Select } from "@orchestra/ui-session/components/ui/input.tsx";
import { ApiFailure, describe, type OrchestraApi } from "./api.ts";
import { DelayedPending, Problem } from "./pending.tsx";
import { leadSettingsQuery, meQuery, modelsQuery, useSaveLeadSettings } from "./queries.ts";
import { keys } from "./query-keys.ts";
import { PREFERENCE_TEXT, preferenceText } from "./preferences-model.ts";
import { usePreferences } from "./use-preferences.ts";
import { trackingModeOf } from "./work-view-model.ts";
import { setTheme, useTheme, type ThemeChoice } from "@orchestra/ui-session/lib/theme.ts";

export const TRACKING_MODE_TEXT: Record<TrackingMode, { title: string; text: string }> = {
  threads: { title: "Threads only", text: "No work items" },
  simple: { title: "Simple issues", text: "Open or closed" },
  workflow: { title: "Workflow", text: "States and a board" },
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

/** The project tracking cards and the short agent-start choice. */
export function TrackingModeSection({ api, project }: { api: OrchestraApi; project: Project }) {
  const setMode = useSetTrackingMode(api, project.id);
  const me = useQuery(meQuery(api));
  const canReadLead = allows(project.role, "write");
  const lead = useQuery({ ...leadSettingsQuery(api, project.id), enabled: canReadLead });
  const saveLead = useSaveLeadSettings(api, project.id);
  const current = trackingModeOf(project);
  const editable = allows(project.role, "admin") && project.state === "active";
  const canChangeAutoStart = project.state === "active" && canReadLead && Boolean(lead.data && me.data && lead.data.ownerUserId === me.data.id);
  const error = setMode.error
    ? setMode.error instanceof ApiFailure && setMode.error.status === 404
      ? "This Orchestra server cannot change the tracking mode yet."
      : describe(setMode.error)
    : lead.error ? describe(lead.error) : saveLead.error ? describe(saveLead.error) : null;
  const setAutoStart = (value: string) => {
    if (!lead.data || saveLead.isPending) return;
    void saveLead.mutateAsync({ autoStart: value === "start", model: lead.data.model, expectedVersion: lead.data.version }).catch(() => undefined);
  };
  return (
    <div className="space-y-3">
      <div role="group" aria-label="Tracking mode" className="grid gap-2 sm:grid-cols-3">
        {TRACKING_MODES.map((mode) => {
          const selected = mode === current;
          return <button key={mode} type="button" aria-pressed={selected} disabled={!editable || setMode.isPending}
            onClick={() => { if (!selected) setMode.mutate(mode); }}
            className={`flex min-h-[60px] flex-col gap-1 rounded-md border px-3 py-2.5 text-left disabled:cursor-default ${selected ? "border-border-strong bg-selection" : "border-input hover:bg-accent"} ${!editable && !selected ? "opacity-60" : ""}`}>
            <span className="flex items-center gap-2 text-[13px] font-medium"><span aria-hidden="true" className={`size-3 rounded-full border ${selected ? "border-primary bg-primary shadow-[inset_0_0_0_3px_var(--color-selection)]" : "border-border-strong"}`} />{TRACKING_MODE_TEXT[mode].title}</span>
            <span className="pl-5 text-xs text-muted-foreground">{TRACKING_MODE_TEXT[mode].text}</span>
          </button>;
        })}
      </div>
      <div className="flex min-h-12 items-center gap-4 border-b border-border py-2">
        <div className="min-w-0 flex-1">
          <div>Agent runs</div>
          <div className="text-xs text-muted-foreground">Ask first puts a question in the Inbox before a run starts.</div>
        </div>
        {lead.data ? <SegmentedGroup aria-label="Agent runs" value={lead.data.autoStart ? "start" : "ask"} onChange={setAutoStart}
          options={[{ value: "ask", label: "Ask first", disabled: !canChangeAutoStart || saveLead.isPending }, { value: "start", label: "Start at once", disabled: !canChangeAutoStart || saveLead.isPending }]} />
          : <span className="text-xs text-muted-foreground">{canReadLead ? lead.isPending ? "Loading…" : "Not available" : "Members see it"}</span>}
      </div>
      {lead.data && !canChangeAutoStart && <p className="text-xs text-muted-foreground">Only the lead owner can change this.</p>}
      {!editable && <p className="text-xs text-muted-foreground">Only owners change the tracking mode.</p>}
      <Problem message={error} />
    </div>
  );
}

/** The lead model and its current project context. */
export function ProjectSettingsSummary({ api, project }: { api: OrchestraApi; project: Project }) {
  const canReadLead = allows(project.role, "write");
  const lead = useQuery({ ...leadSettingsQuery(api, project.id), enabled: canReadLead });
  const me = useQuery(meQuery(api));
  const models = useQuery({ ...modelsQuery(api, "omp"), enabled: canReadLead && me.data !== undefined });
  const saveLead = useSaveLeadSettings(api, project.id);
  const editable = project.state === "active" && canReadLead && Boolean(lead.data && me.data && lead.data.ownerUserId === me.data.id);
  const modelText = !canReadLead ? "Members see it" : lead.data ? lead.data.model ?? "Sand default" : lead.error ? "Not available" : "…";
  const error = saveLead.error ? describe(saveLead.error) : null;
  return (
    <div className="space-y-3">
      <div className="grid grid-cols-[96px_minmax(0,1fr)] items-center gap-x-3">
        <span className="text-xs text-faint">Model</span>
        {lead.data && editable ? <ModelSelect label="Lead model" value={lead.data.model ?? undefined} models={models.data?.models ?? []}
          placeholder="Sand default" disabled={saveLead.isPending} className="h-7 max-w-64 rounded-md border-0 bg-transparent px-0 text-[13px] text-foreground hover:bg-accent"
          onChange={(model) => void saveLead.mutateAsync({ autoStart: lead.data!.autoStart, model, expectedVersion: lead.data!.version }).catch(() => undefined)} />
          : <span className="text-[13px]">{modelText}</span>}
        <span className="text-xs text-faint">Instructions</span>
        <p className="text-[13px] text-muted-foreground">The built-in lead prompt and the project memory.</p>
      </div>
      {lead.data && !editable && canReadLead && <p className="text-xs text-muted-foreground">Only the lead owner can change its model.</p>}
      <Problem message={error} />
    </div>
  );
}

function PreferenceSection({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) {
  return <section className="pt-8" aria-label={title}>
    <h2 className="type-section-title">{title}</h2>
    {hint && <p className="mt-1 text-xs text-muted-foreground">{hint}</p>}
    <div className="mt-2 border-t border-border">{children}</div>
  </section>;
}

function PreferenceRow({ label, hint, control, reset }: { label: string; hint?: string; control: ReactNode; reset?: ReactNode }) {
  return <div className="flex min-h-12 items-center gap-4 border-b border-border py-2">
    <div className="min-w-0 flex-1"><div>{label}</div>{hint && <div className="text-xs text-muted-foreground">{hint}</div>}</div>
    <div className="flex shrink-0 items-center gap-2">{control}{reset}</div>
  </div>;
}

function PreferenceSwitch({ label, checked, disabled, onChange }: { label: string; checked: boolean; disabled?: boolean; onChange: () => void }) {
  return <button type="button" role="switch" aria-label={label} aria-checked={checked} disabled={disabled} onClick={onChange}
    className="group relative inline-flex h-4 w-7 shrink-0 items-center rounded-full bg-input transition-colors aria-checked:bg-primary disabled:cursor-not-allowed disabled:opacity-50">
    <span aria-hidden="true" className="absolute left-0.5 size-3 rounded-full bg-background transition-transform group-aria-checked:translate-x-3 group-aria-checked:bg-white" />
  </button>;
}

const GROUP_BY_OPTIONS = Object.entries(PREFERENCE_TEXT.groupBy.values).map(([value, label]) => ({ value, label }));

/** My preferences: one default, or an optional override in the selected project. */
export function PreferencesTable({ api, project, projects, onProjectChange }: {
  api: OrchestraApi;
  project: Pick<Project, "id" | "name" | "kind"> | null;
  projects?: readonly Pick<Project, "id" | "name" | "kind">[];
  onProjectChange?: (projectId: string | null) => void;
}) {
  const personal = usePreferences(api, project?.id ?? null);
  const theme = useTheme();
  const values = personal.preferences;
  const loading = personal.loading;
  const scopeId = project?.id ?? null;
  const projectName = project?.kind === "workspace" ? "Workspace" : project?.name;
  const save = (key: PreferenceKey, value: unknown, target = scopeId) => personal.save({ [key]: value } as SetPreferencesBody["values"], target).catch(() => undefined);
  const reset = (key: PreferenceKey) => project ? <button type="button" className="text-xs text-muted-foreground hover:text-foreground" onClick={() => void save(key, null, project.id)}>Use default</button> : null;
  const inherited = (key: PreferenceKey) => project && personal.source(key) === "project"
    ? `${projectName} overrides this with ${preferenceText(key, values[key] as Preferences[PreferenceKey])}`
    : project ? `Using your default: ${preferenceText(key, values[key] as Preferences[PreferenceKey])}` : undefined;
  const error = personal.error
    ? personal.error instanceof ApiFailure && personal.error.status === 404
      ? "This Orchestra server does not keep preferences yet: the built-in values apply."
      : describe(personal.error)
    : null;
  const inbox = values.inboxNotify;
  const setInbox = (kind: Preferences["inboxNotify"][number], checked: boolean) => {
    const next = new Set(inbox);
    if (checked) next.add(kind);
    else next.delete(kind);
    void save("inboxNotify", (["questions", "approvals", "reviews", "failed-runs"] as const).filter((candidate) => next.has(candidate)));
  };
  const options = (key: "density" | "workView" | "threadDetail" | "startPage") => {
    const choices = key === "workView" ? [{ value: "board", label: "Board" }, { value: "list", label: "List" }]
      : Object.entries(PREFERENCE_TEXT[key].values).map(([value, label]) => ({ value, label }));
    return choices.map(({ value, label }) => ({
      value,
      label,
      ...(key === "workView" ? { icon: value === "board" ? <Columns3 aria-hidden="true" /> : <List aria-hidden="true" /> } : {}),
    }));
  };
  return (
    <section className="flex flex-col" aria-label="My preferences">
      <div className="flex min-h-11 items-center gap-2">
        <p className="min-w-0 flex-1 text-xs text-muted-foreground">Applies to you only. Set a default here, then change it for one project.</p>
        <label htmlFor="preference-scope" className="text-xs text-muted-foreground">Scope</label>
        <Select id="preference-scope" aria-label="Scope" className="w-auto [&_select]:h-7 [&_select]:w-auto [&_select]:min-w-28 [&_select]:border-0 [&_select]:bg-transparent [&_select]:px-2 [&_select]:text-[13px] [&_select]:font-medium [&_select]:text-foreground [&_select]:hover:bg-accent [&_svg]:text-faint"
          value={project?.id ?? ""} disabled={!projects || !onProjectChange} onChange={(event) => onProjectChange?.(event.target.value || null)}>
          <option value="">All projects</option>
          {projects?.map((candidate) => <option key={candidate.id} value={candidate.id}>{candidate.kind === "workspace" ? "Workspace" : candidate.name}</option>)}
        </Select>
      </div>
      <Problem message={error} />
      {loading ? <DelayedPending label="Loading your preferences…" /> : <>
        <PreferenceSection title="Appearance">
          <PreferenceRow label="Theme" control={<SegmentedGroup aria-label="Theme" value={theme.choice} onChange={(value) => setTheme(value as ThemeChoice)}
            options={[{ value: "system", label: "System" }, { value: "dark", label: "Dark" }, { value: "light", label: "Light" }]} />} />
          <PreferenceRow label="Focus rings" hint="Strong draws a 2 px ring with an offset on every focused control."
            control={<SegmentedGroup aria-label="Focus rings" value={personal.document.defaults.focusRings ?? PREFERENCE_DEFAULTS.focusRings}
              onChange={(value) => void save("focusRings", value)} options={[{ value: "subtle", label: "Subtle" }, { value: "strong", label: "Strong" }]} />} />
          <PreferenceRow label="Density" control={<SegmentedGroup aria-label="Density" value={values.density} onChange={(value) => void save("density", value)} options={options("density")} />} />
        </PreferenceSection>
        <PreferenceSection title="Work">
          <PreferenceRow label="View" hint={inherited("workView")} control={<SegmentedGroup aria-label="View" value={values.workView} onChange={(value) => void save("workView", value)} options={options("workView")} />} reset={personal.source("workView") === "project" ? reset("workView") : null} />
          <PreferenceRow label="Group by" hint={inherited("groupBy")} control={<Select aria-label="Group by" className="w-auto [&_select]:h-7 [&_select]:w-auto [&_select]:min-w-24 [&_select]:border-0 [&_select]:bg-transparent [&_select]:px-2 [&_select]:text-[13px] [&_select]:text-foreground [&_select]:hover:bg-accent [&_svg]:text-faint"
            value={values.groupBy} onChange={(event) => void save("groupBy", event.target.value)}>{GROUP_BY_OPTIONS.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}</Select>} reset={personal.source("groupBy") === "project" ? reset("groupBy") : null} />
          <PreferenceRow label="Show cancelled and older done items" control={<PreferenceSwitch label="Show cancelled and older done items" checked={values.showCancelled || values.showOlderDone} disabled={loading}
            onChange={() => { const next = !(values.showCancelled || values.showOlderDone); void personal.save({ showCancelled: next, showOlderDone: next }, scopeId).catch(() => undefined); }} />} />
        </PreferenceSection>
        <PreferenceSection title="Threads and start">
          <PreferenceRow label="Thread detail" hint={inherited("threadDetail")} control={<SegmentedGroup aria-label="Thread detail" value={values.threadDetail} onChange={(value) => void save("threadDetail", value)} options={options("threadDetail")} />} reset={personal.source("threadDetail") === "project" ? reset("threadDetail") : null} />
          <PreferenceRow label="Start page" hint={inherited("startPage")} control={<SegmentedGroup aria-label="Start page" value={values.startPage} onChange={(value) => void save("startPage", value)} options={options("startPage")} />} reset={personal.source("startPage") === "project" ? reset("startPage") : null} />
        </PreferenceSection>
        <PreferenceSection title="Inbox" hint="Which events go to Needs you.">
          <PreferenceRow label="Questions from the lead" control={<PreferenceSwitch label="Questions from the lead" checked={inbox.includes("questions")} disabled={loading} onChange={() => setInbox("questions", !inbox.includes("questions"))} />} />
          <PreferenceRow label="Approvals" control={<PreferenceSwitch label="Approvals" checked={inbox.includes("approvals")} disabled={loading} onChange={() => setInbox("approvals", !inbox.includes("approvals"))} />} />
          <PreferenceRow label="Pull requests to review" control={<PreferenceSwitch label="Pull requests to review" checked={inbox.includes("reviews")} disabled={loading} onChange={() => setInbox("reviews", !inbox.includes("reviews"))} />} />
          <PreferenceRow label="Failed agent runs" control={<PreferenceSwitch label="Failed agent runs" checked={inbox.includes("failed-runs")} disabled={loading} onChange={() => setInbox("failed-runs", !inbox.includes("failed-runs"))} />} />
        </PreferenceSection>
      </>}
    </section>
  );
}

/** Kept as a focused control for any settings surface that only exposes accessibility preferences. */
export function AccessibilityPreferences({ api }: { api: OrchestraApi }) {
  const personal = usePreferences(api);
  return <PreferenceRow label="Focus rings" hint={PREFERENCE_TEXT.focusRings.hint}
    control={<SegmentedGroup aria-label="Focus rings" value={personal.preferences.focusRings}
      onChange={(value) => void personal.save({ focusRings: value as Preferences["focusRings"] }, null).catch(() => undefined)}
      options={Object.entries(PREFERENCE_TEXT.focusRings.values).map(([value, label]) => ({ value, label, disabled: personal.loading }))} />} />;
}

