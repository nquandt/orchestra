import { Suspense, lazy, useEffect, useRef, useState, type FormEvent } from "react";
import { useQuery } from "@tanstack/react-query";
import { ArrowLeft, Trash2 } from "lucide-react";
import { allows, ROLES, type DispatchSettingsBody, type Member, type NeedsYouCard, type Project, type Role, type WorkItem } from "@orchestra/orchestra-contract";
import { needsYouCardKey, needsYouItemIsTerminal, needsYouItemKey, orderNeedsYouCards } from "./needs-you-model.ts";

import { Badge } from "@orchestra/ui-session/components/ui/badge.tsx";
import { EmptyState, LoadingState } from "@orchestra/ui-session/components/app-state.tsx";
import { Button } from "@orchestra/ui-session/components/ui/button.tsx";

import { Input, Label, Select } from "@orchestra/ui-session/components/ui/input.tsx";
import { RepositoryPicker } from "@orchestra/ui-session/components/repository-picker.tsx";
import { PageHeader } from "@orchestra/ui-session/components/settings-page.tsx";
import { relTime } from "@orchestra/ui-session/lib/utils.ts";
import { ApiFailure, describe, type OrchestraApi } from "./api.ts";
import { go } from "./route.ts";
import { PROJECT_TABS, projectMemberLabel, type ProjectTabId } from "./project-tabs.tsx";
import { LeadProjectPage } from "./lead.tsx";
import { heldReasonText, requestKindText } from "./requests.tsx";
import { PullRequestList, SubmissionLinks } from "./submission.tsx";
import type { WorkItemShortcut } from "./shortcut-registry.ts";
import { DelayedPending, Problem } from "./pending.tsx";

import { availableReposQuery, dispatchSettingsQuery, membersQuery, needsYouQuery, projectQuery, projectsQuery, reposQuery, useCreateProject, useNeedsYouItemStates, useProjectChange, useRenameProject, useSubmitHeld } from "./queries.ts";

// The large parts load as their own chunks, on the first open (or a hover of their link).
const WorkBoard = lazy(() => import("./work-board.tsx").then((module) => ({ default: module.WorkBoard })));
const ProjectMemory = lazy(() => import("./memory.tsx").then((module) => ({ default: module.ProjectMemory })));
export const ItemPage = lazy(() => import("./item-page.tsx").then((module) => ({ default: module.ItemPage })));
export const SettingsPage = lazy(() => import("./settings.tsx").then((module) => ({ default: module.SettingsPage })));

export function HomePage({ api, projects, projectsError, personId }: { api: OrchestraApi; projects: Project[] | null; projectsError: string | null; personId: string }) {
  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-6 p-4 sm:px-6">
      <PageHeader title="Chats" />
      <Problem message={projectsError} />
      <NeedsYou api={api} projects={projects} personId={personId} />
      <EmptyState>Select a chat from the list to open it.</EmptyState>
    </div>
  );
}

export function ProjectsPage({ api, focusNewProjectRequest = null, onNewProjectFocusHandled }: {
  api: OrchestraApi;
  focusNewProjectRequest?: number | null;
  onNewProjectFocusHandled?: (request: number) => void;
}) {
  const archived = useQuery(projectsQuery(api, "archived"));
  const projects = archived.data;
  const error = archived.error ? describe(archived.error) : null;
  const createProject = useCreateProject(api);
  const [name, setName] = useState("");
  const busy = createProject.isPending;
  const [createError, setCreateError] = useState<string | null>(null);
  const projectNameRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (focusNewProjectRequest === null) return;
    projectNameRef.current?.focus();
    onNewProjectFocusHandled?.(focusNewProjectRequest);
  }, [focusNewProjectRequest, onNewProjectFocusHandled]);

  const create = async (event: FormEvent) => {
    event.preventDefault();
    try {
      const project = await createProject.mutateAsync(name.trim());
      setName("");
      setCreateError(null);
      go({ page: "project", id: project.id });
    } catch (e) {
      setCreateError(describe(e));
    }
  };

  return (
    <div className="flex flex-col gap-6">
      <PageHeader title="Projects" back={<a href="#/" aria-label="Back to Chats" className="flex size-10 items-center justify-center rounded-md hover:bg-accent"><ArrowLeft className="size-5" /></a>} />
      <section className="flex flex-col gap-2">
        <h2 className="text-sm font-semibold">New project</h2>
        <form onSubmit={create} className="flex gap-2">
          <Input ref={projectNameRef} aria-label="Project name" placeholder="New project name" maxLength={80} value={name} onChange={(e) => setName(e.target.value)} />
          <Button type="submit" variant="default" disabled={busy || !name.trim()}>Create</Button>
        </form>
        <Problem message={createError} />
      </section>
      <section className="flex flex-col gap-2">
        <h2 className="text-sm font-semibold">Archived projects</h2>
        <Problem message={error} />
        {projects && projects.length === 0 && <EmptyState>No archived projects.</EmptyState>}
        <ul className="divide-y rounded-md border">
          {projects?.map((project) => <li key={project.id}>
            <a href={`#/projects/${encodeURIComponent(project.id)}`} className="flex min-h-11 items-center gap-3 px-3 py-2.5 hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
              <span className="min-w-0 flex-1 truncate font-medium">{project.name}</span>
              <Badge tone={project.role === "owner" ? "info" : "outline"}>{project.role}</Badge>
              <span className="w-24 text-right text-xs text-muted-foreground">{relTime(Date.parse(project.updatedAt))}</span>
            </a>
          </li>)}
        </ul>
      </section>
    </div>
  );
}

export function ProjectPage({ api, id, tab = "work", personId, focusComposerRequest = null, onComposerFocusHandled, focusWorkItemRequest = null, onWorkItemFocusHandled, onFocusedWorkItemChange }: {
  api: OrchestraApi;
  id: string;
  tab?: ProjectTabId;
  personId: string;
  focusComposerRequest?: number | null;
  onComposerFocusHandled?: (request: number) => void;
  focusWorkItemRequest?: number | null;
  onWorkItemFocusHandled?: (request: number) => void;
  onFocusedWorkItemChange: (item: WorkItem | null, run: ((action: WorkItemShortcut) => void) | null) => void;
}) {
  const project = useQuery(projectQuery(api, id));
  const members = useQuery({ ...membersQuery(api, id), enabled: tab === "settings" });
  const renameProject = useRenameProject(api, id);
  const changeProject = useProjectChange(api, id);
  const [problem, setProblem] = useState<string | null>(null);
  const [confirmArchive, setConfirmArchive] = useState(false);

  const run = async (work: () => Promise<unknown>) => {
    try {
      await work();
      setProblem(null);
    } catch (e) {
      setProblem(describe(e));
    }
  };

  const p = project.data;
  if (project.error && !p) {
    return (
      <div className="flex flex-col gap-3">
        <PageHeader title="Project" back={<a href={tab === "chats" ? "#/" : "#/projects"} aria-label={tab === "chats" ? "Back to chats" : "Back to projects"} className="flex size-10 items-center justify-center rounded-md hover:bg-accent"><ArrowLeft className="size-5" /></a>} />
        <Problem message={describe(project.error)} />
      </div>
    );
  }
  if (!p) return <DelayedPending label="Loading…" />;
  const owner = allows(p.role, "admin");
  const open = p.state === "active";
  const content = {
    chats: <LeadProjectPage api={api} project={p} focusComposerRequest={focusComposerRequest} onComposerFocusHandled={onComposerFocusHandled} />,
    work: <Suspense fallback={<DelayedPending label="Loading the board…" />}><WorkBoard key={personId} api={api} project={p} personId={personId} createFocusRequest={focusWorkItemRequest} onCreateFocusHandled={onWorkItemFocusHandled} onFocusedWorkItemChange={onFocusedWorkItemChange} /></Suspense>,
    settings: (
      <div className="flex w-full max-w-3xl flex-col gap-6">
        <section className="flex flex-col gap-2">
          <h2 className="text-sm font-semibold">{p.kind === "workspace" ? "Workspace settings" : "Project settings"}</h2>
          <Problem message={problem} />
          {owner && open && p.kind !== "workspace" && <Rename project={p} onRename={(name) => run(() => renameProject.mutateAsync(name))} />}
        </section>
        <Suspense fallback={<DelayedPending label="Loading project memory…" />}><ProjectMemory api={api} projectId={id} /></Suspense>
        {owner && open && <DispatchSettingsPanel api={api} projectId={id} />}
        {p.kind !== "workspace" && <ProjectRepositories api={api} projectId={id} editable={owner && open} />}
        <section className="flex flex-col gap-2">
          <h2 className="text-sm font-semibold">Members</h2>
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
            <h2 className="text-sm font-semibold">Archive</h2>
            <p className="text-xs text-muted-foreground">An archived project is read only. It cannot be opened again in this version.</p>
            {confirmArchive ? <div role="group" aria-label="Confirm project archive" className="flex flex-wrap items-center gap-2">
              <span className="mr-auto text-xs">Archive {p.name}?</span>
              <Button size="sm" variant="outline" onClick={() => setConfirmArchive(false)}>Keep project</Button>
              <Button variant="danger" size="sm" onClick={() => void run(() => changeProject.mutateAsync({ kind: "archive" }))}>Confirm archive</Button>
            </div> : <Button variant="danger" size="sm" onClick={() => setConfirmArchive(true)}>Archive project</Button>}
          </section>
        )}
      </div>
    ),
  };
  const activeTab = PROJECT_TABS.find((candidate) => candidate.id === tab) ?? PROJECT_TABS[0]!;

  return (
    <div className={tab === "chats" ? "flex h-full min-h-0 flex-col gap-4" : "flex flex-col gap-4"}>
      <PageHeader title={p.name} sub={`${p.state} · you: ${p.role}`} back={<a href={tab === "chats" ? "#/" : "#/projects"} aria-label={tab === "chats" ? "Back to chats" : "Back to projects"} className="flex size-10 items-center justify-center rounded-md hover:bg-accent"><ArrowLeft className="size-5" /></a>} />
      <nav aria-label={`${p.name} project sections`} role="tablist" className="flex min-w-0 gap-1 overflow-x-auto border-b">
        {PROJECT_TABS.map((projectTab) => (
          <a key={projectTab.id} href={`#/projects/${encodeURIComponent(id)}/${projectTab.id}`} role="tab" aria-selected={projectTab.id === activeTab.id}
            className={`flex min-h-11 shrink-0 items-center border-b-2 px-3 text-sm ${projectTab.id === activeTab.id ? "border-foreground font-medium" : "border-transparent text-muted-foreground hover:text-foreground"}`}>
            {projectTab.label}
          </a>
        ))}
      </nav>
      {activeTab.render({ api, project: p, content })}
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
      <h2 className="text-sm font-semibold">Repositories</h2>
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

const NEEDS_YOU_DISMISSALS = "orchestra.needs-you.dismissed.";

function readDismissedNeedsYou(personId: string): Set<string> {
  try {
    const saved: unknown = JSON.parse(window.localStorage.getItem(`${NEEDS_YOU_DISMISSALS}${personId}`) ?? "[]");
    return new Set(Array.isArray(saved) ? saved.filter((value): value is string => typeof value === "string") : []);
  } catch { return new Set(); }
}

function NeedsYou({ api, projects, personId }: { api: OrchestraApi; projects: Project[] | null; personId: string }) {
  const needsYou = useQuery(needsYouQuery(api));
  const cards = needsYou.data;
  const error = needsYou.error && !cards ? describe(needsYou.error) : null;
  const submitHeldDispatch = useSubmitHeld(api);
  const submitting = submitHeldDispatch.isPending;
  const [actionError, setActionError] = useState<string | null>(null);
  const [dismissed, setDismissed] = useState(() => readDismissedNeedsYou(personId));
  // The state of each card's item, from the boards of their projects (the cache that the boards read too).
  const itemStates = useNeedsYouItemStates(api, cards);

  useEffect(() => { setDismissed(readDismissedNeedsYou(personId)); }, [personId]);
  const submitHeld = async (card: Extract<NeedsYouCard, { kind: "dispatch_held" }>) => {
    setActionError(null);
    try {
      // The card goes when the server took the work: the mutation reads Needs you again.
      await submitHeldDispatch.mutateAsync(card);
    } catch (e) {
      setActionError(describe(e));
    }
  };
  const dismiss = (card: NeedsYouCard) => {
    const next = new Set(dismissed);
    next.add(needsYouCardKey(card));
    setDismissed(next);
    try { window.localStorage.setItem(`${NEEDS_YOU_DISMISSALS}${personId}`, JSON.stringify([...next])); } catch { /* Storage can be disabled. */ }
  };
  const visibleCards = orderNeedsYouCards((cards ?? []).filter((card) => {
    const state = itemStates.get(needsYouItemKey(card));
    return state !== undefined && state !== "checking" && state !== "unknown"
      ? !needsYouItemIsTerminal(state) && !dismissed.has(needsYouCardKey(card))
      : state === "unknown" && !dismissed.has(needsYouCardKey(card));
  }));
  const checking = cards?.some((card) => {
    const state = itemStates.get(needsYouItemKey(card));
    return state === undefined || state === "checking";
  }) ?? false;

  return (
    <section className="flex flex-col gap-2">
      <h2 className="text-sm font-semibold">Needs you</h2>
      <Problem message={error} />
      {cards && visibleCards.length === 0 && (checking
        ? <LoadingState label="Checking item status…" />
        : <p className="text-xs text-muted-foreground">Nothing needs your attention.</p>)}
      <ul className="divide-y rounded-md border">
        {visibleCards.map((card) => {
          const label = card.kind === "sand_grant" ? "Grant needed"
            : card.kind === "dispatch_held" ? (card.reason === "deadline" ? "Time limit reached" : card.reason === "turn_limit" ? "Turn limit reached" : "Session needs attention")
              : card.kind === "dispatch_question" || card.kind === "lead_question" ? "Waiting for your answer"
                : card.kind === "timed_out" ? (card.reason === "pickup" ? "Ready item timed out" : "Review overdue")
                  : "Return limit reached";
          const projectName = projects?.find((project) => project.id === card.projectId)?.name ?? "Project";
          const question = card.kind === "dispatch_question" || card.kind === "lead_question" ? card : null;
          const sandLink = question ? api.sandLink(question.sessionId) : null;
          const hint = card.kind === "dispatch_held" ? heldReasonText(card.reason) : null;
          return <li key={needsYouCardKey(card)}>
            <div className="flex items-start gap-1">
              <button type="button" className="flex min-h-14 min-w-0 flex-1 items-center gap-3 px-3 py-2 text-left hover:bg-accent" onClick={() => card.kind === "lead_question" ? go({ page: "lead-thread", projectId: card.projectId, threadId: card.threadId }) : go({ page: "item", projectId: card.projectId, itemId: card.itemId })}>
                <span className="min-w-0 flex-1">
                  <span className="flex min-w-0 items-center gap-2"><Badge tone="warn" className="shrink-0">{label}</Badge><span className="truncate font-medium">{card.title}</span></span>
                  <span className="block truncate text-xs text-muted-foreground">{projectName}</span>
                </span>
                <span className="shrink-0 text-xs text-muted-foreground">{relTime(Date.parse(card.since))}</span>
              </button>
              <Button type="button" size="sm" variant="ghost" className="m-1 min-h-9 shrink-0" aria-label={`Dismiss ${card.title}`} onClick={() => dismiss(card)}>Dismiss</Button>
            </div>
            {card.kind === "sand_grant" && <p className="px-3 pb-2 text-xs text-muted-foreground">Grant Orchestra in Sand under Settings → Services, then resume the session.</p>}
            {hint && <p className="px-3 pb-2 text-xs text-muted-foreground">{hint}</p>}
            {card.kind === "dispatch_held" && card.canSubmitForReview && <div className="flex flex-col items-start gap-2 px-3 pb-3 text-xs">
              <PullRequestList pullRequests={card.pullRequests} />
              <Button type="button" size="sm" disabled={submitting} onClick={() => void submitHeld(card)}>Submit for review</Button>
              <Problem message={actionError} />
            </div>}
            {question && <p className="px-3 pb-2 text-xs text-muted-foreground">
              The {question.kind === "lead_question" ? (question.delegationId ? "child session" : "lead") : "agent"} asks {requestKindText(question.requestKind)}.{" "}
              {sandLink ? <a className="underline underline-offset-2" href={sandLink} target="_blank" rel="noreferrer">Answer in Sand</a> : "Answer it in Sand."}
            </p>}
            {card.kind === "timed_out" && card.submission && <div className="px-3 pb-2">
              <SubmissionLinks submission={card.submission} sandLink={api.sandLink(card.submission.ref)} compact />
            </div>}
          </li>;
        })}
      </ul>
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

