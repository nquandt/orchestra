// The Settings page of a project (`#/projects/{id}/settings`), in two layers. Project settings (every member; only owners
// change them): how the project tracks work, a summary, name, memory, sessions, repositories, members, archive.
// My preferences (only the person): the person's default and project value of each preference (settings-layers.tsx).
import { Suspense, lazy, useEffect, useState, type FormEvent } from "react";
import { useQuery } from "@tanstack/react-query";
import { Trash2 } from "lucide-react";
import { allows, ROLES, type DispatchSettingsBody, type Member, type Project, type Role } from "@orchestra/orchestra-contract";
import { Badge } from "@orchestra/ui-session/components/ui/badge.tsx";
import { EmptyState } from "@orchestra/ui-session/components/app-state.tsx";
import { Button } from "@orchestra/ui-session/components/ui/button.tsx";
import { Input, Label, Select } from "@orchestra/ui-session/components/ui/input.tsx";
import { RepositoryPicker } from "@orchestra/ui-session/components/repository-picker.tsx";
import { ApiFailure, describe, type OrchestraApi } from "./api.ts";
import { projectMemberLabel } from "./project-tabs.tsx";
import { StableLabel } from "./layout.tsx";
import { DelayedPending, Problem } from "./pending.tsx";
import { PreferencesTable, ProjectSettingsSummary, TrackingModeSection } from "./settings-layers.tsx";
import { availableReposQuery, dispatchSettingsQuery, membersQuery, reposQuery, useProjectChange, useRenameProject } from "./queries.ts";

const ProjectMemory = lazy(() => import("./memory.tsx").then((module) => ({ default: module.ProjectMemory })));

export function ProjectSettings({ api, project: p }: { api: OrchestraApi; project: Project }) {
  const id = p.id;
  const members = useQuery(membersQuery(api, id));
  const renameProject = useRenameProject(api, id);
  const changeProject = useProjectChange(api, id);
  const [problem, setProblem] = useState<string | null>(null);
  const [confirmArchive, setConfirmArchive] = useState(false);
  const [layer, setLayer] = useState<"project" | "mine">("project");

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
  const layers = <div className="flex flex-wrap items-center gap-2">
    <div role="tablist" aria-label="Settings layers" className="inline-flex rounded-md border border-border p-0.5 text-sm">
      <button type="button" role="tab" aria-selected={layer === "project"} onClick={() => setLayer("project")}
        className={`rounded px-3 py-1 ${layer === "project" ? "bg-accent font-medium" : "text-muted-foreground hover:text-foreground"}`}><StableLabel text={p.kind === "workspace" ? "Workspace settings" : `Project settings: ${projectName}`} /></button>
      <button type="button" role="tab" aria-selected={layer === "mine"} onClick={() => setLayer("mine")}
        className={`rounded px-3 py-1 ${layer === "mine" ? "bg-accent font-medium" : "text-muted-foreground hover:text-foreground"}`}><StableLabel text="My preferences" /></button>
    </div>
    <span className="ml-auto text-xs text-muted-foreground">{layer === "project" ? `Applies to everyone in ${projectName}` : "Applies to you only"}</span>
  </div>;
  if (layer === "mine") {
    return <div className="flex w-full flex-col gap-8">
      {layers}
      <PreferencesTable api={api} project={p} />
    </div>;
  }
  return (
    <div className="flex w-full flex-col gap-8">
      {layers}
      <TrackingModeSection api={api} project={p} />
      <ProjectSettingsSummary api={api} project={p} />
      <section className="flex flex-col gap-2">
        <h2 className="type-section-title">{p.kind === "workspace" ? "Workspace name" : "Project name"}</h2>
        <Problem message={problem} />
        {owner && open && p.kind !== "workspace" ? <Rename project={p} onRename={(name) => run(() => renameProject.mutateAsync(name))} /> : <p className="text-sm">{projectName}</p>}
      </section>
      <Suspense fallback={<DelayedPending label="Loading project memory…" />}><ProjectMemory api={api} projectId={id} /></Suspense>
      {owner && open && <DispatchSettingsPanel api={api} projectId={id} />}
      {p.kind !== "workspace" && <ProjectRepositories api={api} projectId={id} editable={owner && open} />}
      <section className="flex flex-col gap-2">
        <h2 className="type-section-title">Members</h2>
        <Problem message={members.error ? describe(members.error) : null} />
        <ul className="divide-y rounded-md border">
          {members.data?.map((member) => (
            <MemberRow key={member.userId} member={member} editable={owner && open && p.kind !== "workspace"}
              onRole={(role) => run(() => changeProject.mutateAsync({ kind: "set-member", ref: member.userId, role }))}
              onRemove={() => run(() => changeProject.mutateAsync({ kind: "remove-member", ref: member.userId }))} />
          ))}
        </ul>
        {owner && open && p.kind !== "workspace" && <AddMember onAdd={(ref, role) => run(() => changeProject.mutateAsync({ kind: "set-member", ref, role }))} />}
      </section>
      {owner && open && p.kind !== "workspace" && (
        <section className="flex flex-col gap-2 rounded-md border border-danger/40 p-3">
          <h2 className="type-section-title">Archive</h2>
          <p className="text-xs text-muted-foreground">An archived project is read only. It cannot be opened again in this version.</p>
          {confirmArchive ? <div role="group" aria-label="Confirm project archive" className="flex flex-wrap items-center gap-2">
            <span className="mr-auto text-xs">Archive {p.name}?</span>
            <Button size="sm" variant="outline" onClick={() => setConfirmArchive(false)}>Keep project</Button>
            <Button variant="danger" size="sm" onClick={() => void run(() => changeProject.mutateAsync({ kind: "archive" }))}>Confirm archive</Button>
          </div> : <Button variant="danger" size="sm" onClick={() => setConfirmArchive(true)}>Archive project</Button>}
        </section>
      )}
      <p className="text-xs text-muted-foreground">These settings apply to every member of {projectName}. Only owners change them.</p>
    </div>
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
    <section className="flex flex-col gap-2">
      <h2 className="type-section-title">Repositories</h2>
      <Problem message={error} />
      <Problem message={actionError} />
      {repos?.length === 0 && <EmptyState className="py-0 text-left text-xs">No repositories have been added.</EmptyState>}
      {!repos && !error && <DelayedPending label="Loading repositories…" />}
      <ul className="divide-y rounded-md border">
        {repos?.map((binding) => (
          <li key={binding.repo} className="flex items-center gap-3 px-3 py-2.5">
            <div className="min-w-0 flex-1">
              <p className="truncate font-mono text-xs">{binding.repo}</p>
              <p className="text-xs text-muted-foreground">Base branch override: {binding.baseBranch || "none"}</p>
              <p className="text-xs text-muted-foreground">Repository default: {binding.defaultBranch ?? (binding.verified ? "not reported" : "not checked")}</p>
              <p className="text-xs text-muted-foreground">{binding.verified ? "Verified with Sand" : "Not verified"}</p>
            </div>
            {editable && (confirmRemove === binding.repo ? (
              <div className="flex items-center gap-2" role="group" aria-label={`Confirm removal of ${binding.repo}`}>
                <span className="text-xs">Remove this repository?</span>
                <Button variant="outline" size="sm" disabled={busy} onClick={() => void remove(binding.repo)}>Confirm</Button>
                <Button variant="ghost" size="sm" disabled={busy} onClick={() => setConfirmRemove(null)}>Cancel</Button>
              </div>
            ) : (
              <Button aria-label={`Remove ${binding.repo}`} variant="outline" size="sm" className="min-h-10" disabled={busy} onClick={() => setConfirmRemove(binding.repo)}>
                <Trash2 aria-hidden="true" /> Remove
              </Button>
            ))}
          </li>
        ))}
      </ul>
      {editable && !adding && <Button className="min-h-10 self-start" onClick={openAdd}>Add repository</Button>}
      {editable && adding && (
        <form onSubmit={add} className="flex flex-wrap items-end gap-2 rounded-md border p-3">
          {available?.login === "missing" && (
            <p className="w-full text-xs text-muted-foreground" role="status">No Git login is configured in Sand. You can still type a public repository key or URL.</p>
          )}
          {availableError && (
            <p className="w-full text-xs text-muted-foreground" role="status">Repository list unavailable: {availableError} You can still type a public repository key or URL.</p>
          )}
          <RepositoryPicker
            className="min-w-48 flex-1"
            label="Repository"
            repositories={available?.repositories ?? []}
            selected={repo ? [repo] : []}
            onChange={(selected) => setRepo(selected.at(-1) ?? "")}
            multiple={false}
            loading={availableLoading}
          />
          <label className="flex min-w-40 flex-1 flex-col gap-1 text-xs">
            Base branch (optional)
            <Input aria-label="Base branch (optional)" className="h-10 text-[16px]" placeholder="Repository default" value={baseBranch} onChange={(event) => setBaseBranch(event.target.value)} />
          </label>
          <Button type="submit" size="sm" className="min-h-10" disabled={busy || !repo.trim()}>Add repository</Button>
          <Button type="button" size="sm" variant="ghost" className="min-h-10" disabled={busy} onClick={() => setAdding(false)}>Cancel</Button>
        </form>
      )}
    </section>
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

