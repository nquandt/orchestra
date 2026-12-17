// The project settings page: tracking, lead, repositories, agent runs, members and archive controls.
import { Suspense, lazy, useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { Box, GitBranch, Plus, Trash2, Zap } from "lucide-react";
import { allows, ROLES, type DispatchSettingsBody, type LeadThreadKind, type Member, type Project, type Role } from "@orchestra/orchestra-contract";
import { Badge } from "@orchestra/ui-session/components/ui/badge.tsx";
import { EmptyState } from "@orchestra/ui-session/components/app-state.tsx";
import { Button } from "@orchestra/ui-session/components/ui/button.tsx";
import { SegmentedGroup } from "@orchestra/ui-session/components/ui/segmented-group.tsx";
import { Input, Label, Select, Textarea } from "@orchestra/ui-session/components/ui/input.tsx";
import { ModelSelect } from "@orchestra/ui-session/components/model-select.tsx";
import { RepositoryPicker } from "@orchestra/ui-session/components/repository-picker.tsx";
import { ApiFailure, describe, type OrchestraApi } from "./api.ts";
import { projectMemberLabel } from "./project-tabs.tsx";
import { DelayedPending, Problem } from "./pending.tsx";
import { availableReposQuery, dispatchSettingsQuery, leadSettingsQuery, membersQuery, meQuery, modelsQuery, projectAgentQuery, reposQuery, useProjectChange, useRenameProject, useSaveLeadSettings, useSetProjectAgent } from "./queries.ts";
import { TrackingModeSection } from "./settings-layers.tsx";
import { clearRouteLeaveGuard, registerRouteLeaveGuard } from "./route.ts";

const ProjectMemory = lazy(() => import("./memory.tsx").then((module) => ({ default: module.ProjectMemory })));
interface ProjectLeadSettingsDraft {
  projectId: string;
  expectedVersion: number;
  expectedLeadVersion: number;
  autoStart: boolean;
  model: string | null;
  defaultKind: LeadThreadKind;
  defaultThinking: string | null;
  instructions: string;
}

export function ProjectSettings({ api, project: p }: { api: OrchestraApi; project: Project }) {
  const id = p.id;
  const members = useQuery(membersQuery(api, id));
  const renameProject = useRenameProject(api, id);
  const changeProject = useProjectChange(api, id);
  const canReadLead = allows(p.role, "write");
  const me = useQuery(meQuery(api));
  const lead = useQuery({ ...leadSettingsQuery(api, id), enabled: canReadLead });
  const models = useQuery({ ...modelsQuery(api, "omp"), enabled: canReadLead && me.data !== undefined });
  const saveLeadSettings = useSaveLeadSettings(api, id);
  const [problem, setProblem] = useState<string | null>(null);
  const [leadSaveMessage, setLeadSaveMessage] = useState<string | null>(null);
  const [confirmArchive, setConfirmArchive] = useState(false);
  const [activeSection, setActiveSection] = useState("tracking");
  const [leadDraft, setLeadDraft] = useState<ProjectLeadSettingsDraft | null>(null);
  const [pendingHash, setPendingHash] = useState<string | null>(null);
  const discardAndLeaveButton = useRef<HTMLButtonElement>(null);

  const run = async (work: () => Promise<unknown>) => {
    try {
      await work();
      setProblem(null);
    } catch (e) {
      setProblem(describe(e));
    }
  };

  const owner = allows(p.role, "admin");
  const open = p.state === "active";
  const projectName = p.kind === "workspace" ? "Workspace" : p.name;
  const currentUserId = me.data?.id ?? null;
  const leadDefaultsAvailable = lead.data?.defaultKind !== undefined && lead.data?.projectSettingsVersion !== undefined && lead.data?.instructions !== undefined;
  const baseDraft: ProjectLeadSettingsDraft | null = lead.data ? {
    projectId: id,
    expectedVersion: lead.data.projectSettingsVersion ?? lead.data.version,
    expectedLeadVersion: lead.data.version,
    autoStart: lead.data.autoStart,
    model: lead.data.model,
    defaultKind: lead.data.defaultKind ?? "quick",
    defaultThinking: lead.data.defaultThinking ?? null,
    instructions: lead.data.instructions ?? "",
  } : null;
  const activeDraft = leadDraft?.projectId === id ? leadDraft : null;
  const values = activeDraft ?? baseDraft;
  const leadDraftDirty = Boolean(activeDraft && baseDraft && (
    activeDraft.autoStart !== baseDraft.autoStart || activeDraft.model !== baseDraft.model ||
    activeDraft.defaultKind !== baseDraft.defaultKind || activeDraft.defaultThinking !== baseDraft.defaultThinking ||
    activeDraft.instructions !== baseDraft.instructions
  ));
  const canEditModel = open && canReadLead && lead.data?.ownerUserId === currentUserId;
  const canEditDefaults = owner && open && canReadLead && leadDefaultsAvailable;
  const modelChoices = models.data?.models ?? [];
  const selectedModel = values?.model ?? models.data?.default ?? "";
  const selectedModelChoice = modelChoices.find((choice) => choice.id === selectedModel);
  const thinkingLevels = leadDefaultsAvailable ? selectedModelChoice?.thinkingLevels ?? selectedModelChoice?.effortLevels ?? [] : [];
  const selectedThinking = values?.defaultThinking && thinkingLevels.includes(values.defaultThinking)
    ? values.defaultThinking
    : "";
  const sections = [
    { id: "tracking", label: "Tracking", visible: true },
    { id: "lead", label: "Lead", visible: true },
    { id: "agent", label: "Agent", visible: p.kind !== "workspace" },
    { id: "repositories", label: "Repositories", visible: p.kind !== "workspace" },
    { id: "agent-runs", label: "Agent runs", visible: owner && open },
    { id: "members", label: "Members", visible: true },
    { id: "danger-zone", label: "Danger zone", visible: owner && open && p.kind !== "workspace" },
  ].filter((item) => item.visible);
  const section = (sectionId: string, title: string, description: string, content: ReactNode) => (
    <section id={`project-settings-${sectionId}`} className="grid scroll-mt-4 gap-4 border-b border-border py-7 sm:grid-cols-[224px_minmax(0,1fr)] sm:gap-8" aria-labelledby={`project-settings-${sectionId}-title`}>
      <div>
        <h2 id={`project-settings-${sectionId}-title`} className="type-section-title">{title}</h2>
        <p className="mt-1 text-xs text-muted-foreground">{description}</p>
      </div>
      <div className="min-w-0">{content}</div>
    </section>
  );

  const updateLeadDraft = (patch: Partial<ProjectLeadSettingsDraft>) => {
    const currentLead = lead.data;
    if (!currentLead) return;
    setLeadDraft((current) => {
      const base = current?.projectId === id ? current : {
        projectId: id,
        expectedVersion: currentLead.projectSettingsVersion ?? currentLead.version,
        expectedLeadVersion: currentLead.version,
        autoStart: currentLead.autoStart,
        model: currentLead.model,
        defaultKind: currentLead.defaultKind ?? "quick",
        defaultThinking: currentLead.defaultThinking ?? null,
        instructions: currentLead.instructions ?? "",
      };
      return { ...base, ...patch };
    });
    setLeadSaveMessage(null);
  };

  const changeModel = (model: string) => {
    if (!lead.data) return;
    if (canEditDefaults) {
      updateLeadDraft({ model });
      return;
    }
    if (!canEditModel || saveLeadSettings.isPending) return;
    setLeadSaveMessage(null);
    void saveLeadSettings.mutateAsync({ autoStart: lead.data.autoStart, model, expectedVersion: lead.data.version })
      .then(() => setLeadSaveMessage("Lead model saved."))
      .catch((failure: unknown) => {
        if (failure instanceof ApiFailure && failure.code === "version_conflict") {
          setLeadSaveMessage("Lead settings changed. Reloading the latest values.");
          void lead.refetch();
        } else setProblem(describe(failure));
      });
  };

  const saveDraft = async () => {
    if (!activeDraft || !leadDraftDirty || !canEditDefaults) return;
    setProblem(null);
    setLeadSaveMessage(null);
    try {
      await saveLeadSettings.mutateAsync({
        autoStart: activeDraft.autoStart,
        model: activeDraft.model,
        defaultKind: activeDraft.defaultKind,
        defaultThinking: activeDraft.defaultThinking,
        instructions: activeDraft.instructions,
        expectedVersion: activeDraft.expectedVersion,
        expectedLeadVersion: activeDraft.expectedLeadVersion,
      });
      setLeadDraft(null);
      setLeadSaveMessage("Settings saved.");
    } catch (failure) {
      if (failure instanceof ApiFailure && failure.code === "version_conflict") {
        setLeadDraft(null);
        setLeadSaveMessage("Settings changed elsewhere. The latest values were reloaded.");
        await lead.refetch();
      } else setProblem(describe(failure));
    }
  };

  const requestLeave = useCallback((nextHash: string) => {
    if (!leadDraftDirty) return false;
    setPendingHash(nextHash);
    return true;
  }, [leadDraftDirty]);

  useEffect(() => {
    if (!leadDraftDirty) return;
    return registerRouteLeaveGuard(requestLeave);
  }, [leadDraftDirty, requestLeave]);

  useEffect(() => {
    if (pendingHash !== null) discardAndLeaveButton.current?.focus();
  }, [pendingHash]);

  const discardDraft = () => {
    setLeadDraft(null);
    setLeadSaveMessage(null);
  };

  const discardAndLeave = () => {
    const nextHash = pendingHash;
    setPendingHash(null);
    setLeadDraft(null);
    clearRouteLeaveGuard();
    if (nextHash !== null) location.hash = nextHash;
  };

  return (
    <>
      <div className="mx-auto flex w-full max-w-[1000px] flex-col gap-6 px-6 pt-4 pb-12 sm:flex-row sm:gap-10">
        <nav aria-label="Settings sections" className="flex shrink-0 flex-wrap gap-0.5 sm:w-40 sm:flex-col sm:pt-4">
          {sections.map((item) => <button key={item.id} type="button" aria-current={activeSection === item.id ? "location" : undefined}
            onClick={() => { setActiveSection(item.id); document.getElementById(`project-settings-${item.id}`)?.scrollIntoView({ block: "start" }); }}
            className={`flex h-[30px] items-center rounded-md px-2.5 text-left text-[13px] ${activeSection === item.id ? "bg-accent font-medium text-foreground" : "text-muted-foreground hover:bg-accent hover:text-foreground"}`}>
            {item.label}
          </button>)}
        </nav>
        <div className="min-w-0 flex-1">
          <Problem message={problem} />
          {section("tracking", "Tracking", "How the project tracks work.", <TrackingModeSection api={api} project={p}
            autoStartDraft={canEditDefaults ? values?.autoStart : undefined}
            onAutoStartChange={canEditDefaults ? (autoStart) => updateLeadDraft({ autoStart }) : undefined} />)}
          {section("lead", "Lead", "The agent that answers in every thread of this project.", <div className="space-y-4">
            <div className="grid grid-cols-[96px_minmax(0,1fr)] items-center gap-x-3 gap-y-3">
              <span className="text-xs text-faint">Model</span>
              {lead.data && canEditModel ? <ModelSelect label="Lead model" value={values?.model ?? undefined} models={modelChoices}
                placeholder="Sand default" disabled={saveLeadSettings.isPending} className="h-7 max-w-64 rounded-md border-0 bg-transparent px-0 text-[13px] text-foreground hover:bg-accent"
                onChange={changeModel} />
                : <span className="text-[13px]">{!canReadLead ? "Members see it" : lead.data?.model ?? "Sand default"}</span>}
              {leadDefaultsAvailable && values ? <>
                <Label>New threads start as</Label>
                <SegmentedGroup aria-label="New threads start as" value={values.defaultKind}
                  onChange={(value) => updateLeadDraft({ defaultKind: value as LeadThreadKind })}
                  options={[{ value: "quick", label: "Quick", icon: <Zap />, disabled: !canEditDefaults }, { value: "work", label: "Work", icon: <Box />, disabled: !canEditDefaults }]} />
                {thinkingLevels.length > 0 && <>
                  <Label>Thinking</Label>
                  <SegmentedGroup aria-label="Default thinking level" value={selectedThinking}
                    onChange={(value) => updateLeadDraft({ defaultThinking: value })}
                    options={thinkingLevels.map((level) => ({ value: level, label: `${level.charAt(0).toUpperCase()}${level.slice(1)}`, disabled: !canEditDefaults }))} />
                </>}
                <Label htmlFor="project-lead-instructions" className="self-start pt-1">Instructions</Label>
                <Textarea id="project-lead-instructions" rows={2} maxLength={4000} value={values.instructions} disabled={!canEditDefaults}
                  onChange={(event) => updateLeadDraft({ instructions: event.target.value })} className="min-h-14" />
              </> : <>
                <span className="text-xs text-faint">Instructions</span>
                <p className="text-[13px] text-muted-foreground">{canReadLead ? "Project lead defaults are not available on this server." : "Members see it."}</p>
              </>}
            </div>
            <Problem message={lead.error ? describe(lead.error) : null} />
            {lead.data && !canEditModel && canReadLead && <p className="text-xs text-muted-foreground">Only the lead owner can change its model.</p>}
            {leadSaveMessage && <p className="text-xs text-muted-foreground" role="status">{leadSaveMessage}</p>}
          </div>)}
          {p.kind !== "workspace" && section("agent", "Agent", "The team agent from Agent Plane: its personas and MCP servers go into new sessions.", <ProjectAgentPanel api={api} projectId={id} editable={owner && open} />)}
          {p.kind !== "workspace" && section("repositories", "Repositories", "Agents clone these, in this order.", <ProjectRepositories api={api} projectId={id} editable={owner && open} />)}
          {leadDefaultsAvailable ? <div className="flex flex-wrap items-center gap-2 border-t border-border pt-3">
            <span className="min-w-0 flex-1 text-xs text-muted-foreground">Applies to everyone in {projectName}. Only owners can change it.</span>
            <Button variant="ghost" disabled={!leadDraftDirty || saveLeadSettings.isPending} onClick={discardDraft}>Discard</Button>
            <Button variant="default" disabled={!canEditDefaults || !leadDraftDirty || saveLeadSettings.isPending} onClick={() => void saveDraft()}>Save changes</Button>
          </div> : <p className="border-t border-border pt-5 text-xs text-muted-foreground">Applies to everyone in {projectName}. Only owners can change it.</p>}
          {owner && open && section("agent-runs", "Agent runs", "A person starts each ready work item.", <DispatchSettingsPanel api={api} projectId={id} />)}
          {section("members", "Members", "People who can see and work in this project.", <>
            <Problem message={members.error ? describe(members.error) : null} />
            <ul className="divide-y divide-border">
              {members.data?.map((member) => <MemberRow key={member.userId} member={member} editable={owner && open && p.kind !== "workspace"}
                onRole={(role) => run(() => changeProject.mutateAsync({ kind: "set-member", ref: member.userId, role }))}
                onRemove={() => run(() => changeProject.mutateAsync({ kind: "remove-member", ref: member.userId }))} />)}
            </ul>
            {owner && open && p.kind !== "workspace" && <AddMember onAdd={(ref, role) => run(() => changeProject.mutateAsync({ kind: "set-member", ref, role }))} />}
          </>)}
          {owner && open && p.kind !== "workspace" && section("danger-zone", "Danger zone", "Actions that change or archive this project.", <div className="space-y-3">
            <p className="text-xs text-muted-foreground">An archived project is read only. It cannot be opened again in this version.</p>
            {confirmArchive ? <div role="group" aria-label="Confirm project archive" className="flex flex-wrap items-center gap-2">
              <span className="mr-auto text-xs">Archive {p.name}?</span>
              <Button size="sm" variant="outline" onClick={() => setConfirmArchive(false)}>Keep project</Button>
              <Button variant="danger" size="sm" onClick={() => void run(() => changeProject.mutateAsync({ kind: "archive" }))}>Confirm archive</Button>
            </div> : <Button variant="danger" size="sm" onClick={() => setConfirmArchive(true)}>Archive project</Button>}
          </div>)}
          <details className="border-t border-border pt-3">
            <summary className="cursor-pointer text-xs text-muted-foreground">Project name and memory</summary>
            <div className="mt-3 space-y-4">
              {owner && open && p.kind !== "workspace" ? <Rename project={p} onRename={(name) => run(() => renameProject.mutateAsync(name))} /> : <p className="text-[13px]">{projectName}</p>}
              {p.key && <p className="text-xs text-muted-foreground">Key <span className="font-mono text-foreground" title="The key of the project. It does not change.">{p.key}</span></p>}
              <Suspense fallback={<DelayedPending label="Loading project memory…" />}><ProjectMemory api={api} projectId={id} /></Suspense>
            </div>
          </details>
        </div>
      </div>
      {pendingHash !== null && <div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/50 p-4" onKeyDown={(event) => {
        if (event.key === "Escape") { event.preventDefault(); setPendingHash(null); }
      }}>
        <div role="alertdialog" aria-modal="true" aria-labelledby="project-settings-leave-title" aria-describedby="project-settings-leave-description"
          className="w-full max-w-sm rounded-lg border border-border bg-popover p-5 shadow-xl">
          <h2 id="project-settings-leave-title" className="type-section-title">Unsaved project settings</h2>
          <p id="project-settings-leave-description" className="mt-2 text-[13px] text-muted-foreground">Discard your changes and leave {projectName} settings?</p>
          <div className="mt-5 flex justify-end gap-2">
            <Button variant="outline" onClick={() => setPendingHash(null)}>Keep editing</Button>
            <Button ref={discardAndLeaveButton} variant="danger" onClick={discardAndLeave}>Discard and leave</Button>
          </div>
        </div>
      </div>}
    </>
  );
}

function ProjectRepositories({ api, projectId, editable }: { api: OrchestraApi; projectId: string; editable: boolean }) {
  const reposResult = useQuery(reposQuery(api, projectId));
  const repos = reposResult.data;
  const error = reposResult.error ? describe(reposResult.error) : null;
  const changeProject = useProjectChange(api, projectId);
  const [repo, setRepo] = useState("");
  const [baseBranch, setBaseBranch] = useState("");
  const [actionError, setActionError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  // The person's repositories load when the add form opens; the project changes read them again.
  const availableResult = useQuery({ ...availableReposQuery(api, projectId), enabled: adding });
  const available = availableResult.data ?? null;
  const availableError = availableResult.error ? describe(availableResult.error) : null;
  const availableLoading = availableResult.isFetching && !available;
  const busy = changeProject.isPending;
  const [confirmRemove, setConfirmRemove] = useState<string | null>(null);

  const openAdd = () => setAdding(true);

  const add = async (event: FormEvent) => {
    event.preventDefault();
    if (!repo.trim()) return;
    try {
      await changeProject.mutateAsync({ kind: "add-repo", repo, baseBranch: baseBranch || undefined });
      setRepo("");
      setBaseBranch("");
      setActionError(null);
    } catch (failure) {
      const message = failure instanceof ApiFailure && failure.code === "git_login_missing"
        ? "Sign in to your Git host in Sand before adding this repository."
        : failure instanceof ApiFailure && failure.code === "repo_unreachable"
          ? "Sand could not access this repository with your Git login. Check the URL and your Git host permissions."
          : describe(failure);
      setActionError(message);
    }
  };

  const remove = async (key: string) => {
    try {
      await changeProject.mutateAsync({ kind: "remove-repo", repo: key });
      setConfirmRemove(null);
    } catch (failure) {
      setActionError(describe(failure));
    }
  };

  return (
    <div className="space-y-3">
      <Problem message={error} />
      <Problem message={actionError} />
      {repos?.length === 0 && <EmptyState className="py-0 text-left text-xs">No repositories have been added.</EmptyState>}
      {!repos && !error && <DelayedPending label="Loading repositories…" />}
      <ul className="divide-y divide-border" aria-label="Repositories">
        {repos?.map((binding) => (
          <li key={binding.repo} className="flex min-h-9 items-center gap-2 border-b border-border text-[13px] last:border-0">
            <GitBranch aria-hidden="true" className="size-3.5 shrink-0 text-faint" />
            <span className="min-w-0 flex-1 truncate font-mono text-xs" title={binding.repo}>{binding.repo}</span>
            <span className="w-20 shrink-0 truncate font-mono text-xs text-muted-foreground" title="Base branch">{binding.baseBranch ?? binding.defaultBranch ?? "—"}</span>
            <span className={`w-24 shrink-0 text-right text-xs ${binding.verified ? "text-ok" : "text-muted-foreground"}`}>{binding.verified ? "Verified" : "Not verified"}</span>
            {editable && (confirmRemove === binding.repo ? (
              <div className="flex shrink-0 items-center gap-1" role="group" aria-label={`Confirm removal of ${binding.repo}`}>
                <Button variant="outline" size="sm" disabled={busy} onClick={() => void remove(binding.repo)}>Confirm</Button>
                <Button variant="ghost" size="sm" disabled={busy} onClick={() => setConfirmRemove(null)}>Cancel</Button>
              </div>
            ) : (
              <Button aria-label={`Remove ${binding.repo}`} variant="ghost" size="iconSm" className="size-7 min-h-7 min-w-7" disabled={busy} onClick={() => setConfirmRemove(binding.repo)}>
                <Trash2 aria-hidden="true" />
              </Button>
            ))}
          </li>
        ))}
      </ul>
      {editable && !adding && <Button variant="ghost" size="sm" className="-ml-2 h-7 min-h-7 self-start" onClick={openAdd}><Plus aria-hidden="true" />Add a repository</Button>}
      {editable && adding && (
        <form onSubmit={add} className="flex flex-col gap-3 rounded-md border p-3">
          {available?.login === "missing" && (
            <p className="w-full text-xs text-muted-foreground" role="status">No Git login is configured in Sand. You can still type a public repository key or URL.</p>
          )}
          {availableError && (
            <p className="w-full text-xs text-muted-foreground" role="status">Repository list unavailable: {availableError} You can still type a public repository key or URL.</p>
          )}
          <RepositoryPicker
            className="w-full"
            label="Repository"
            repositories={available?.repositories ?? []}
            selected={repo ? [repo] : []}
            onChange={(selected) => setRepo(selected.at(-1) ?? "")}
            multiple={false}
            loading={availableLoading}
          />
          <div className="flex flex-wrap items-end gap-2">
            <label className="flex min-w-40 flex-1 flex-col gap-1 text-xs font-medium text-muted-foreground">
              Base branch (optional)
              <Input aria-label="Base branch (optional)" className="h-10 text-[16px]" placeholder="Repository default" value={baseBranch} onChange={(event) => setBaseBranch(event.target.value)} />
            </label>
            <Button type="submit" size="sm" className="min-h-10" disabled={busy || !repo.trim()}>Add repository</Button>
            <Button type="button" size="sm" variant="ghost" className="min-h-10" disabled={busy} onClick={() => setAdding(false)}>Cancel</Button>
          </div>
        </form>
      )}
    </div>
  );
}

function Rename({ project, onRename }: { project: Project; onRename: (name: string) => Promise<void> }) {
  const [name, setName] = useState(project.name);
  useEffect(() => setName(project.name), [project.name]);
  const changed = name.trim() !== project.name && name.trim() !== "";
  return (
    <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); if (changed) void onRename(name.trim()); }}>
      <Input aria-label="Project name" maxLength={80} value={name} onChange={(e) => setName(e.target.value)} />
      <Button type="submit" disabled={!changed}>Rename</Button>
    </form>
  );
}

function MemberRow({ member, editable, onRole, onRemove }: {
  member: Member; editable: boolean; onRole: (role: Role) => void; onRemove: () => void;
}) {
  const fixed = !editable || member.creator;
  const label = projectMemberLabel(member);
  return (
    <li className="flex items-center gap-3 px-3 py-2">
      <div className="min-w-0 flex-1">
        <div className="truncate font-medium" title={member.login ? undefined : member.userId}>
          {label}
          {member.you && <span className="ml-1.5 text-xs text-muted-foreground">(you)</span>}
          {member.creator && <span className="ml-1.5 text-xs text-muted-foreground">creator</span>}
        </div>
        {member.login && <div className="truncate font-mono text-[11px] text-muted-foreground">{member.userId}</div>}
      </div>
      {fixed ? (
        <Badge tone={member.role === "owner" ? "info" : "outline"}>{member.role}</Badge>
      ) : (
        <>
          <Select aria-label={`Role of ${label}`} className="w-28" value={member.role} onChange={(e) => onRole(e.target.value as Role)}>
            {ROLES.map((r) => <option key={r} value={r}>{r}</option>)}
          </Select>
          <Button variant="ghost" size="iconSm" aria-label={`Remove ${label}`} onClick={onRemove}>
            <Trash2 />
          </Button>
        </>
      )}
    </li>
  );
}

function AddMember({ onAdd }: { onAdd: (ref: string, role: Role) => Promise<void> }) {
  const [ref, setRef] = useState("");
  const [role, setRole] = useState<Role>("member");
  return (
    <form className="flex flex-col gap-1.5" onSubmit={(e) => { e.preventDefault(); if (ref.trim()) void onAdd(ref.trim(), role).then(() => setRef("")); }}>
      <Label htmlFor="member-ref">Add a member: a sign-in name of a person who signed in once, or a user id</Label>
      <div className="flex gap-2">
        <Input id="member-ref" placeholder="bob@example.com" value={ref} onChange={(e) => setRef(e.target.value)} />
        <Select aria-label="Role" className="w-28" value={role} onChange={(e) => setRole(e.target.value as Role)}>
          {ROLES.map((r) => <option key={r} value={r}>{r}</option>)}
        </Select>
        <Button type="submit" disabled={!ref.trim()}>Add</Button>
      </div>
    </form>
  );
}

function ProjectAgentPanel({ api, projectId, editable }: { api: OrchestraApi; projectId: string; editable: boolean }) {
  const state = useQuery(projectAgentQuery(api, projectId));
  const choose = useSetProjectAgent(api, projectId);
  const [problem, setProblem] = useState<string | null>(null);
  const value = state.data;
  if (state.error && !value) return <Problem message={describe(state.error)} />;
  if (!value) return <DelayedPending label="Loading the agent" />;
  const change = async (agentId: string | null) => {
    try {
      await choose.mutateAsync(agentId);
      setProblem(null);
    } catch (error) {
      setProblem(describe(error));
    }
  };
  const shown = value.current ?? null;
  return (
    <div className="space-y-3">
      <Problem message={problem} />
      {!value.connected && (
        <p className="text-xs text-muted-foreground">Agent Plane is not connected to this Orchestra. Sessions start with the project instructions only.</p>
      )}
      {value.agentId && !shown && value.connected && (
        <p className="text-xs text-muted-foreground">
          The agent <code>{value.agentId}</code> no longer names this project in its registry entry. Sessions start without it.
        </p>
      )}
      {shown ? (
        <div className="rounded-md border px-3 py-2 text-sm">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-semibold">{shown.displayName}</span>
            {shown.team && <Badge tone="outline">{shown.team}</Badge>}
          </div>
          {shown.description && <p className="mt-1 text-xs text-muted-foreground">{shown.description}</p>}
          <dl className="mt-2 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-xs">
            <dt className="text-muted-foreground">Lead persona</dt><dd>{shown.lead ?? "the agent's instructions"}</dd>
            <dt className="text-muted-foreground">Worker persona</dt><dd>{shown.worker ?? "the agent's instructions"}</dd>
            <dt className="text-muted-foreground">MCP servers</dt>
            <dd>{shown.mcp.length > 0 ? shown.mcp.map((server) => server.name).join(", ") : "none"}</dd>
          </dl>
          {shown.instructionsPreview && <p className="mt-2 line-clamp-3 text-xs text-muted-foreground">{shown.instructionsPreview}</p>}
        </div>
      ) : (
        !value.agentId && <p className="text-xs text-muted-foreground">No agent. Sessions start with the project instructions only.</p>
      )}
      {editable && value.connected && (
        <Label>Team agent
          <Select
            value={value.agentId ?? ""}
            disabled={choose.isPending}
            onChange={(event) => void change(event.target.value || null)}
          >
            <option value="">No agent</option>
            {value.available.map((agent) => <option key={agent.id} value={agent.id}>{agent.displayName}</option>)}
          </Select>
        </Label>
      )}
      {value.key && (
        <p className="text-[11px] text-muted-foreground">
          An agent is in this list when its registry entry names the project key <code>{value.key}</code> under <code>orchestra.projects</code>.
        </p>
      )}
    </div>
  );
}

function DispatchSettingsPanel({ api, projectId }: { api: OrchestraApi; projectId: string }) {
  const settings = useQuery(dispatchSettingsQuery(api, projectId));
  const value = settings.data;
  const error = settings.error && !value ? describe(settings.error) : null;
  const saveSettings = useProjectChange(api, projectId);
  const [cap, setCap] = useState("2");
  const [retryLimit, setRetryLimit] = useState("1");
  const [backoffMinutes, setBackoffMinutes] = useState("2");
  const [startMinutes, setStartMinutes] = useState("2");
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!value) return;
    setCap(String(value.cap));
    setRetryLimit(String(value.retryLimit));
    setBackoffMinutes(String(value.backoffStartMs / 60_000));
    setStartMinutes(String(value.startLimitMs / 60_000));
  }, [value]);

  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (!value) return;
    setBusy(true);
    try {
      const body: DispatchSettingsBody = {
        pickup: "manual",
        cap: Number(cap),
        retryLimit: Number(retryLimit),
        backoffStartMs: Math.round(Number(backoffMinutes) * 60_000),
        startLimitMs: Math.round(Number(startMinutes) * 60_000),
        expectedVersion: value.version,
      };
      await saveSettings.mutateAsync({ kind: "dispatch-settings", settings: body });
      setProblem(null);
    } catch (error) {
      setProblem(describe(error));
    } finally {
      setBusy(false);
    }
  };

  return (
    <details className="rounded-md border px-3 py-2">
      <summary className="cursor-pointer text-xs font-semibold">Session settings</summary>
      <Problem message={error ?? problem} />
      <form className="mt-3 grid gap-2 sm:grid-cols-2" onSubmit={save}>
        <p className="text-xs text-muted-foreground">Sessions start manually. Automatic starts are disabled.</p>
        <Label>Live session cap
          <Input type="number" min={1} max={10} value={cap} onChange={(event) => setCap(event.target.value)} />
        </Label>
        <Label>Automatic retries
          <Input type="number" min={0} max={10} value={retryLimit} onChange={(event) => setRetryLimit(event.target.value)} />
        </Label>
        <Label>Retry backoff start (minutes)
          <Input type="number" min={0.5} max={60} step={0.5} value={backoffMinutes} onChange={(event) => setBackoffMinutes(event.target.value)} />
        </Label>
        <Label>Session start limit (minutes)
          <Input type="number" min={0.5} max={10} step={0.5} value={startMinutes} onChange={(event) => setStartMinutes(event.target.value)} />
        </Label>
        <div className="flex items-end"><Button type="submit" size="sm" className="min-h-10" disabled={busy || !value}>Save settings</Button></div>
      </form>
      <p className="mt-2 text-[11px] text-muted-foreground">A person starts each ready work item.</p>
    </details>
  );
}

