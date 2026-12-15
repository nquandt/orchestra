import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type FormEvent } from "react";
import { ArrowLeft, LogIn, Trash2, X } from "lucide-react";
import { allows, ROLES, type AvailableProjectRepoList, type DispatchSettingsBody, type Me, type Member, type NeedsYouCard, type Project, type Role, type WorkItem, type WorkItemDetail } from "@orchestra/orchestra-contract";
import { needsYouCardKey, needsYouItemIsTerminal, needsYouItemKey, orderNeedsYouCards } from "./needs-you-model.ts";
import { SessionStore } from "@orchestra/client-core/store.ts";
import type { RequestDecision, SessionSnapshot, StreamEvent } from "@orchestra/client-core/types.ts";
import type { SessionWorkLink } from "@orchestra/orchestra-contract";
import { Badge } from "@orchestra/ui-session/components/ui/badge.tsx";
import { EmptyState, ErrorState, LoadingState } from "@orchestra/ui-session/components/app-state.tsx";
import { Button } from "@orchestra/ui-session/components/ui/button.tsx";
import { RequestCard } from "@orchestra/ui-session/components/requests.tsx";
import { Transcript } from "@orchestra/ui-session/components/transcript.tsx";
import { Input, Label, Select, Textarea } from "@orchestra/ui-session/components/ui/input.tsx";
import { RepositoryPicker } from "@orchestra/ui-session/components/repository-picker.tsx";
import { PageHeader, SettingsPageFrame, SettingsSection, SettingsSignOutButton } from "@orchestra/ui-session/components/settings-page.tsx";
import { relTime } from "@orchestra/ui-session/lib/utils.ts";
import { ApiFailure, describe, type OrchestraApi } from "./api.ts";
import { go } from "./route.ts";
import { ProjectMemory } from "./memory.tsx";
import { latestAgentMessage, personLabel, PROJECT_TABS, projectMemberLabel, requesterLabel, WORK_STATE_LABELS, workCardPullRequests, workCauseText, type ProjectTabId } from "./project-tabs.tsx";
import { LeadProjectPage } from "./lead.tsx";
import { heldReasonText, requestKindText, WaitingForAnswer } from "./requests.tsx";
import { PullRequestList, pullRequestHref, pullRequestText, SubmissionLinks } from "./submission.tsx";
import { isOldSession, recordNote, workBoardColumns, workCardRepository, workCardSessionChip, workItemsForColumn, type WorkCardSessionTone } from "./work-board-model.ts";
import { readWorkBoardPreferences, writeWorkBoardPreferences } from "./work-board-preferences.ts";
import type { WorkItemShortcut } from "./shortcut-registry.ts";

function Problem({ message }: { message: string | null }) {
  return message ? <ErrorState>{message}</ErrorState> : null;
}

export function useLoad<T>(load: () => Promise<T>, enabled = true) {
  const [value, setValue] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const reload = useCallback(() => {
    load().then((v) => { setValue(v); setError(null); }, (e) => setError(describe(e)));
  }, [load]);
  useEffect(() => { if (enabled) reload(); }, [enabled, reload]);
  return { value, error, reload, setValue };
}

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
  const load = useCallback(() => api.projects("archived"), [api]);
  const { value: projects, error, reload } = useLoad(load);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const projectNameRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (focusNewProjectRequest === null) return;
    projectNameRef.current?.focus();
    onNewProjectFocusHandled?.(focusNewProjectRequest);
  }, [focusNewProjectRequest, onNewProjectFocusHandled]);

  const create = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    try {
      const project = await api.createProject(name.trim());
      setName("");
      setCreateError(null);
      go({ page: "project", id: project.id });
    } catch (e) {
      setCreateError(describe(e));
    } finally {
      setBusy(false);
      reload();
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
  const loadProject = useCallback(() => api.project(id), [api, id]);
  const loadMembers = useCallback(() => api.members(id), [api, id]);
  const project = useLoad(loadProject);
  const members = useLoad(loadMembers, tab === "settings");
  const [problem, setProblem] = useState<string | null>(null);
  const [confirmArchive, setConfirmArchive] = useState(false);

  const run = async (work: () => Promise<unknown>) => {
    try {
      await work();
      setProblem(null);
    } catch (e) {
      setProblem(describe(e));
    }
    project.reload();
    members.reload();
  };

  const p = project.value;
  if (project.error) {
    return (
      <div className="flex flex-col gap-3">
        <PageHeader title="Project" back={<a href={tab === "chats" ? "#/" : "#/projects"} aria-label={tab === "chats" ? "Back to chats" : "Back to projects"} className="flex size-10 items-center justify-center rounded-md hover:bg-accent"><ArrowLeft className="size-5" /></a>} />
        <Problem message={project.error} />
      </div>
    );
  }
  if (!p) return <LoadingState label="Loading…" />;
  const owner = allows(p.role, "admin");
  const open = p.state === "active";
  const content = {
    chats: <LeadProjectPage api={api} project={p} focusComposerRequest={focusComposerRequest} onComposerFocusHandled={onComposerFocusHandled} />,
    work: <WorkBoard key={personId} api={api} project={p} personId={personId} createFocusRequest={focusWorkItemRequest} onCreateFocusHandled={onWorkItemFocusHandled} onFocusedWorkItemChange={onFocusedWorkItemChange} />, 
    settings: (
      <div className="flex w-full max-w-3xl flex-col gap-6">
        <section className="flex flex-col gap-2">
          <h2 className="text-sm font-semibold">{p.kind === "workspace" ? "Workspace settings" : "Project settings"}</h2>
          <Problem message={problem} />
          {owner && open && p.kind !== "workspace" && <Rename project={p} onRename={(name) => run(() => api.rename(id, name))} />}
        </section>
        <ProjectMemory api={api} projectId={id} />
        {owner && open && <DispatchSettingsPanel api={api} projectId={id} />}
        {p.kind !== "workspace" && <ProjectRepositories api={api} projectId={id} editable={owner && open} />}
        <section className="flex flex-col gap-2">
          <h2 className="text-sm font-semibold">Members</h2>
          <Problem message={members.error} />
          <ul className="divide-y rounded-md border">
            {members.value?.map((member) => (
              <MemberRow key={member.userId} member={member} editable={owner && open && p.kind !== "workspace"}
                onRole={(role) => run(() => api.setMember(id, member.userId, role))}
                onRemove={() => run(() => api.removeMember(id, member.userId))} />
            ))}
          </ul>
          {owner && open && p.kind !== "workspace" && <AddMember onAdd={(ref, role) => run(() => api.setMember(id, ref, role))} />}
        </section>
        {owner && open && p.kind !== "workspace" && (
          <section className="flex flex-col gap-2 rounded-md border border-danger/40 p-3">
            <h2 className="text-sm font-semibold">Archive</h2>
            <p className="text-xs text-muted-foreground">An archived project is read only. It cannot be opened again in this version.</p>
            {confirmArchive ? <div role="group" aria-label="Confirm project archive" className="flex flex-wrap items-center gap-2">
              <span className="mr-auto text-xs">Archive {p.name}?</span>
              <Button size="sm" variant="outline" onClick={() => setConfirmArchive(false)}>Keep project</Button>
              <Button variant="danger" size="sm" onClick={() => void run(() => api.archive(id))}>Confirm archive</Button>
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
  const load = useCallback(() => api.repositories(projectId), [api, projectId]);
  const { value: repos, error, reload } = useLoad(load);
  const [repo, setRepo] = useState("");
  const [baseBranch, setBaseBranch] = useState("");
  const [actionError, setActionError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [available, setAvailable] = useState<AvailableProjectRepoList | null>(null);
  const [availableError, setAvailableError] = useState<string | null>(null);
  const [availableLoading, setAvailableLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState<string | null>(null);

  const loadAvailable = useCallback(async () => {
    setAvailableLoading(true);
    setAvailableError(null);
    try {
      setAvailable(await api.availableRepositories(projectId));
    } catch (failure) {
      setAvailable(null);
      setAvailableError(describe(failure));
    } finally {
      setAvailableLoading(false);
    }
  }, [api, projectId]);

  const openAdd = () => {
    setAdding(true);
    if (available === null && !availableLoading) void loadAvailable();
  };

  const add = async (event: FormEvent) => {
    event.preventDefault();
    if (!repo.trim()) return;
    setBusy(true);
    try {
      await api.addRepository(projectId, repo, baseBranch || undefined);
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
    } finally {
      setBusy(false);
      reload();
      void loadAvailable();
    }
  };

  const remove = async (key: string) => {
    setBusy(true);
    try {
      await api.removeRepository(projectId, key);
      setConfirmRemove(null);
    } catch (failure) {
      setActionError(describe(failure));
    } finally {
      setBusy(false);
      reload();
      if (available !== null) void loadAvailable();
    }
  };

  return (
    <section className="flex flex-col gap-2">
      <h2 className="text-sm font-semibold">Repositories</h2>
      <Problem message={error} />
      <Problem message={actionError} />
      {repos?.length === 0 && <EmptyState className="py-0 text-left text-xs">No repositories have been added.</EmptyState>}
      {!repos && !error && <LoadingState label="Loading repositories…" />}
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
type NeedsYouItemStatus = WorkItem["state"] | "checking" | "unknown";

function readDismissedNeedsYou(personId: string): Set<string> {
  try {
    const saved: unknown = JSON.parse(window.localStorage.getItem(`${NEEDS_YOU_DISMISSALS}${personId}`) ?? "[]");
    return new Set(Array.isArray(saved) ? saved.filter((value): value is string => typeof value === "string") : []);
  } catch { return new Set(); }
}

function NeedsYou({ api, projects, personId }: { api: OrchestraApi; projects: Project[] | null; personId: string }) {
  const load = useCallback(() => api.needsYou(), [api]);
  const { value: cards, error, reload } = useLoad(load);
  const [submitting, setSubmitting] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [dismissed, setDismissed] = useState(() => readDismissedNeedsYou(personId));
  const [itemStates, setItemStates] = useState<Map<string, NeedsYouItemStatus>>(new Map());

  useEffect(() => { setDismissed(readDismissedNeedsYou(personId)); }, [personId]);
  useEffect(() => {
    let live = true;
    if (!cards) return () => { live = false; };
    const byProject = new Map<string, NeedsYouCard[]>();
    for (const card of cards) {
      const projectCards = byProject.get(card.projectId);
      if (projectCards) projectCards.push(card);
      else byProject.set(card.projectId, [card]);
    }
    const pending = new Map<string, NeedsYouItemStatus>();
    for (const card of cards) pending.set(needsYouItemKey(card), "checking");
    setItemStates(pending);
    void Promise.all([...byProject].map(async ([projectId, projectCards]) => {
      try {
        const items = await api.workItems(projectId);
        const states = new Map(items.map((item) => [item.id, item.state] as const));
        return projectCards.map((card) => [needsYouItemKey(card), states.get(card.itemId) ?? "unknown"] as const);
      } catch {
        return projectCards.map((card) => [needsYouItemKey(card), "unknown"] as const);
      }
    })).then((results) => {
      if (live) setItemStates(new Map(results.flat()));
    });
    return () => { live = false; };
  }, [api, cards]);

  const submitHeld = async (card: Extract<NeedsYouCard, { kind: "dispatch_held" }>) => {
    setSubmitting(true);
    setActionError(null);
    try {
      await api.submitHeldDispatch(card.projectId, card.itemId, card.version);
      reload();
    } catch (e) {
      setActionError(describe(e));
    } finally {
      setSubmitting(false);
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

function latestDispatchForItem<T extends { itemId: string }>(dispatches: readonly T[] | null | undefined, itemId: string): T | undefined {
  if (!dispatches) return undefined;
  for (let index = dispatches.length - 1; index >= 0; index--) {
    const dispatch = dispatches[index];
    if (dispatch?.itemId === itemId) return dispatch;
  }
  return undefined;
}

const SESSION_CHIP_DOT: Record<WorkCardSessionTone, string> = { info: "bg-info", warn: "bg-warn", danger: "bg-danger" };

function WorkBoard({ api, project, personId, createFocusRequest, onCreateFocusHandled, onFocusedWorkItemChange }: {
  api: OrchestraApi;
  project: Project;
  personId: string;
  createFocusRequest?: number | null;
  onCreateFocusHandled?: (request: number) => void;
  onFocusedWorkItemChange: (item: WorkItem | null, run: ((action: WorkItemShortcut) => void) | null) => void;
}) {
  const loadItems = useCallback(() => api.workItems(project.id), [api, project.id]);
  const loadDispatches = useCallback(() => api.dispatches(project.id), [api, project.id]);
  const loadNeedsYou = useCallback(() => api.needsYou(), [api]);
  const { value: items, error: itemsError, reload: reloadItems } = useLoad(loadItems);
  const { value: dispatches, error: dispatchesError, reload: reloadDispatches } = useLoad(loadDispatches);
  const { value: needsYou, error: needsYouError, reload: reloadNeedsYou } = useLoad(loadNeedsYou);
  const [title, setTitle] = useState("");
  const titleInputRef = useRef<HTMLInputElement>(null);
  const [creatingIn, setCreatingIn] = useState<"proposed" | "ready" | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [focusedId, setFocusedId] = useState<string | null>(null);
  const [peekId, setPeekId] = useState<string | null>(null);
  const [editRequest, setEditRequest] = useState(0);
  const [editRequestItemId, setEditRequestItemId] = useState<string | null>(null);
  const [pendingCancels, setPendingCancels] = useState<WorkItem[]>([]);
  const cancelTimers = useRef(new Map<string, number>());
  const [preferences, setPreferences] = useState(() => readWorkBoardPreferences(personId));
  const cardRefs = useRef(new Map<string, HTMLElement>());
  const writable = project.state === "active" && allows(project.role, "write");
  const columns = useMemo(() => workBoardColumns(preferences.showCancelled), [preferences.showCancelled]);
  const visibleColumns = useMemo(() => columns.map((state) => ({
    state,
    items: workItemsForColumn(items ?? [], state, preferences.showOlderDone),
  })), [columns, items, preferences.showOlderDone]);
  const visibleItems = useMemo(() => visibleColumns.flatMap(({ items: columnItems }) => columnItems), [visibleColumns]);
  const refreshBoard = useCallback(() => {
    void reloadItems();
    void reloadDispatches();
    void reloadNeedsYou();
  }, [reloadItems, reloadDispatches, reloadNeedsYou]);
  const run = useCallback(async (action: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await action();
      setProblem(null);
    } catch (error) {
      setProblem(describe(error));
    } finally {
      setBusy(false);
      refreshBoard();
    }
  }, [refreshBoard]);

  useEffect(() => {
    writeWorkBoardPreferences(personId, preferences);
  }, [personId, preferences]);
  useEffect(() => {
    const timer = window.setInterval(refreshBoard, 30_000);
    window.addEventListener("focus", refreshBoard);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", refreshBoard);
    };
  }, [refreshBoard]);
  useEffect(() => () => {
    for (const timer of cancelTimers.current.values()) window.clearTimeout(timer);
    cancelTimers.current.clear();
  }, []);
  useEffect(() => {
    if (createFocusRequest !== null && createFocusRequest !== undefined) setCreatingIn("proposed");
  }, [createFocusRequest]);
  useEffect(() => {
    if (!creatingIn) return;
    titleInputRef.current?.focus();
    if (creatingIn === "proposed" && createFocusRequest !== null && createFocusRequest !== undefined) {
      onCreateFocusHandled?.(createFocusRequest);
    }
  }, [creatingIn, createFocusRequest, onCreateFocusHandled]);

  const updatePreferences = (change: Partial<typeof preferences>) => {
    setPreferences((current) => ({ ...current, ...change }));
  };
  const queueCancel = useCallback((item: WorkItem) => {
    if (cancelTimers.current.has(item.id)) return;
    const timer = window.setTimeout(() => {
      cancelTimers.current.delete(item.id);
      setPendingCancels((current) => current.filter((candidate) => candidate.id !== item.id));
      void run(() => api.cancelWorkItem(project.id, item.id, item.version));
    }, 8_000);
    cancelTimers.current.set(item.id, timer);
    setPendingCancels((current) => [...current.filter((candidate) => candidate.id !== item.id), item]);
  }, [api, project.id, run]);
  const undoCancel = (itemId: string) => {
    const timer = cancelTimers.current.get(itemId);
    if (timer !== undefined) window.clearTimeout(timer);
    cancelTimers.current.delete(itemId);
    setPendingCancels((current) => current.filter((item) => item.id !== itemId));
  };
  const focusItem = (itemId: string) => {
    setFocusedId(itemId);
    setPeekId((current) => current ? itemId : current);
  };
  const focusRelative = useCallback((direction: -1 | 1) => {
    if (visibleItems.length === 0) return;
    const currentIndex = visibleItems.findIndex((item) => item.id === focusedId);
    const nextIndex = currentIndex < 0
      ? direction > 0 ? 0 : visibleItems.length - 1
      : (currentIndex + direction + visibleItems.length) % visibleItems.length;
    const nextId = visibleItems[nextIndex]!.id;
    window.requestAnimationFrame(() => cardRefs.current.get(nextId)?.focus());
  }, [visibleItems, focusedId]);
  const runShortcut = useCallback((action: WorkItemShortcut, itemId: string) => {
    if (action === "close-peek") {
      setPeekId(null);
      return;
    }
    if (action === "focus-next") {
      focusRelative(1);
      return;
    }
    if (action === "focus-previous") {
      focusRelative(-1);
      return;
    }
    const item = items?.find((candidate) => candidate.id === itemId);
    if (!item) return;
    if (action === "peek") {
      setPeekId((current) => current === item.id ? null : item.id);
    } else if (action === "open") {
      go({ page: "item", projectId: project.id, itemId: item.id });
    } else if (action === "promote" && writable && item.state === "proposed") {
      void run(() => api.promoteWorkItem(project.id, item.id, item.version));
    } else if (action === "start" && writable && item.state === "ready" && api.dispatchEnabled) {
      const currentDispatch = latestDispatchForItem(dispatches, item.id);
      if (currentDispatch?.state === "held") void run(() => api.resumeDispatch(project.id, item.id));
      else if (!currentDispatch || currentDispatch.state === "settled") void run(() => api.startDispatch(project.id, item.id));
    } else if (action === "done" && writable && item.state === "in_review") {
      void run(() => api.completeWorkItem(project.id, item.id, item.version));
    } else if (action === "return" && writable && item.state === "in_review") {
      void run(() => api.returnWorkItem(project.id, item.id, item.version));
    } else if (action === "open-pull-request") {
      const url = workCardPullRequests(item.submission).map((pullRequest) => pullRequestHref(pullRequest.url)).find((value): value is string => value !== null);
      if (url) window.open(url, "_blank", "noopener,noreferrer");
    } else if (action === "cancel" && writable && item.state !== "done" && item.state !== "cancelled") {
      queueCancel(item);
    } else if (action === "edit" && writable && item.state !== "done" && item.state !== "cancelled") {
      setEditRequestItemId(item.id);
      setEditRequest((request) => request + 1);
    }
  }, [api, items, dispatches, project.id, queueCancel, run, focusRelative, writable]);
  const focusedItem = items?.find((item) => item.id === focusedId) ?? null;
  useEffect(() => {
    onFocusedWorkItemChange(focusedItem, focusedItem ? (action) => runShortcut(action, focusedItem.id) : null);
  }, [focusedItem, onFocusedWorkItemChange, runShortcut]);
  useEffect(() => () => onFocusedWorkItemChange(null, null), [onFocusedWorkItemChange]);
  useEffect(() => {
    if (focusedId && !visibleItems.some((item) => item.id === focusedId)) setFocusedId(null);
  }, [focusedId, visibleItems]);

  const create = async (event: FormEvent) => {
    event.preventDefault();
    if (!creatingIn || !title.trim()) return;
    await run(async () => {
      await api.createWorkItem(project.id, title.trim(), creatingIn);
      setTitle("");
      setCreatingIn(null);
    });
  };
  const peekItem = items?.find((item) => item.id === peekId) ?? null;
  const error = itemsError ?? dispatchesError ?? needsYouError ?? problem;

  return (
    <section className="flex min-w-0 flex-col gap-3">
      <header className="flex flex-wrap items-center gap-2">
        <h2 className="text-sm font-semibold">Work</h2>
        <Badge tone="outline">{items?.length ?? 0} items</Badge>
        <div className="ml-auto flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
          <label className="inline-flex items-center gap-1.5"><input type="checkbox" checked={preferences.showCancelled} onChange={(event) => updatePreferences({ showCancelled: event.target.checked })} />Show cancelled</label>
          <label className="inline-flex items-center gap-1.5"><input type="checkbox" checked={preferences.showOlderDone} onChange={(event) => updatePreferences({ showOlderDone: event.target.checked })} />Show older Done</label>
        </div>
      </header>
      <Problem message={error} />
      {!items && !itemsError && <LoadingState label="Loading work board…" className="text-sm" />}
      {/* Below xl the board scrolls sideways; from xl it has its full width, and the column headers stay under the
          project header (a sideways scroll box would stop them). */}
      <div className="min-w-0 overflow-x-auto xl:overflow-x-visible">
        <div className={`grid min-w-[60rem] gap-3 xl:min-w-0 ${columns.length === 6 ? "grid-cols-6" : "grid-cols-5"}`}>
          {visibleColumns.map(({ state, items: inState }) => {
            return <section key={state} aria-label={WORK_STATE_LABELS[state]} className="flex min-h-40 flex-col gap-1.5 rounded-md bg-muted/60 px-1.5 pb-1.5">
              <div className="sticky top-12 z-[5] -mx-1.5 rounded-t-md bg-background">
                <div className="flex items-center gap-1.5 rounded-t-md bg-muted/60 px-3 py-2">
                  <h3 className="min-w-0 flex-1 truncate text-xs font-semibold">{WORK_STATE_LABELS[state]}</h3>
                  <Badge tone="outline">{inState.length}</Badge>
                  {writable && (state === "proposed" || state === "ready") && <button type="button" aria-label={`Add item to ${WORK_STATE_LABELS[state]}`} title={`Add item to ${WORK_STATE_LABELS[state]}`} onClick={() => setCreatingIn(state)} className="flex size-6 items-center justify-center rounded hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">+</button>}
                </div>
              </div>
              {creatingIn === state && <form onSubmit={create} className="flex flex-col gap-1.5">
                <Input ref={titleInputRef} aria-label={`${WORK_STATE_LABELS[state]} work item title`} placeholder="Work item title" maxLength={200} value={title} onChange={(event) => setTitle(event.target.value)} />
                <div className="flex justify-end gap-1">
                  <Button type="button" size="sm" variant="ghost" onClick={() => { setCreatingIn(null); setTitle(""); }}>Dismiss</Button>
                  <Button type="submit" size="sm" disabled={busy || !title.trim()}>Add</Button>
                </div>
              </form>}
              {inState.map((item) => {
                const dispatch = latestDispatchForItem(dispatches, item.id);
                const waiting = needsYou?.some((card) => card.kind === "dispatch_question" && card.itemId === item.id) ?? false;
                const sessionChip = workCardSessionChip({ dispatchState: dispatch?.state, hasSession: Boolean(dispatch?.sessionId), waiting, sandSessionConfigured: api.sandSessionConfigured });
                const pullRequests = workCardPullRequests(item.submission);
                const firstPullRequest = pullRequests[0];
                const firstPullRequestUrl = firstPullRequest ? pullRequestHref(firstPullRequest.url) : null;
                // The pull request chip already names its repository: show the repository only once.
                const repository = firstPullRequest && workCardRepository(item) === firstPullRequest.repository ? null : workCardRepository(item);
                const nextAction: { label: string; action: WorkItemShortcut } | null = !writable ? null
                  : item.state === "proposed" ? { label: "Promote", action: "promote" }
                    : item.state === "ready" && api.dispatchEnabled && (!dispatch || dispatch.state === "held" || dispatch.state === "settled")
                      ? { label: dispatch?.state === "held" ? "Resume session" : "Start session", action: "start" }
                      : item.state === "in_review" ? { label: "Done", action: "done" } : null;
                const moreActions: { label: string; action: WorkItemShortcut }[] = [];
                if (writable && item.state === "in_review") moreActions.push({ label: "Return", action: "return" });
                if (firstPullRequestUrl) moreActions.push({ label: "Open pull request", action: "open-pull-request" });
                if (writable && item.state !== "done" && item.state !== "cancelled") {
                  moreActions.push({ label: "Edit", action: "edit" }, { label: "Cancel", action: "cancel" });
                }
                const hasChips = item.priority !== 0 || sessionChip !== null || firstPullRequest !== undefined || repository !== null || item.dependencyCount > 0;
                return <article key={item.id} ref={(node) => { if (node) cardRefs.current.set(item.id, node); else cardRefs.current.delete(item.id); }} tabIndex={0} onFocus={() => focusItem(item.id)} onClick={(event) => {
                  if ((event.target as HTMLElement).closest("button, a, summary, input")) return;
                  focusItem(item.id);
                  setPeekId(item.id);
                }} aria-label={`${item.title}, ${WORK_STATE_LABELS[item.state]}`} aria-current={peekId === item.id ? "true" : undefined}
                  className={`group relative flex flex-col gap-1.5 rounded-md border bg-background px-2.5 py-2 shadow-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${focusedId === item.id || peekId === item.id ? "border-foreground/50" : "border-border"}`}>
                  <h4 className="line-clamp-3 break-words text-sm leading-snug font-medium">{item.title}</h4>
                  {hasChips && <div className="flex flex-wrap items-center gap-1">
                    {item.priority !== 0 && <Badge tone="outline">priority {item.priority}</Badge>}
                    {sessionChip && <span className="inline-flex max-w-full items-center gap-1 rounded border border-border px-1.5 py-px text-[11px] leading-4" aria-label={`Session ${sessionChip.label}`}><span aria-hidden="true" className={`size-1.5 shrink-0 rounded-full ${SESSION_CHIP_DOT[sessionChip.tone]}`} />{sessionChip.label}</span>}
                    {firstPullRequest && (firstPullRequestUrl
                      ? <a className="max-w-full truncate rounded border border-border px-1.5 py-px text-[11px] leading-4 underline" href={firstPullRequestUrl} target="_blank" rel="noreferrer" onClick={(event) => event.stopPropagation()} title={pullRequestText(firstPullRequest)}>{pullRequestText(firstPullRequest)}</a>
                      : <span className="max-w-full truncate rounded border border-border px-1.5 py-px text-[11px] leading-4" title="Pull request address unavailable">{pullRequestText(firstPullRequest)}</span>)}
                    {repository && <Badge tone="outline" className="max-w-full truncate" title={repository}>{repository}</Badge>}
                    {item.dependencyCount > 0 && <span className="text-[11px] text-muted-foreground">{item.dependencyCount} dependencies</span>}
                  </div>}
                  {(nextAction || moreActions.length > 0) && <div className="absolute right-1.5 bottom-1.5 hidden items-center gap-1 rounded-md border border-border bg-background p-0.5 shadow-sm group-hover:flex group-focus-within:flex">
                    {nextAction && <Button size="sm" variant="ghost" className="h-7 px-2 text-xs" disabled={busy} onClick={() => runShortcut(nextAction.action, item.id)}>{nextAction.label}</Button>}
                    {moreActions.length > 0 && <details className="relative">
                      <summary aria-label={`More actions for ${item.title}`} title="More actions" className="flex size-7 cursor-pointer list-none items-center justify-center rounded hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">...</summary>
                      <div className="absolute right-0 z-10 mt-1 flex min-w-36 flex-col rounded-md border border-border bg-background p-1 shadow-lg">
                        {moreActions.map(({ label, action }) => <button key={action} type="button" disabled={busy} onClick={() => runShortcut(action, item.id)} className="rounded px-2 py-1.5 text-left text-xs hover:bg-accent disabled:opacity-50">{label}</button>)}
                      </div>
                    </details>}
                  </div>}
                </article>;
              })}
              {inState.length === 0 && creatingIn !== state && <p className="px-1.5 text-xs text-muted-foreground">No items</p>}
            </section>;
          })}
        </div>
      </div>
      {/* The peek: a flyout over the right side of the board, under the project header. Its containing block is the
          main area of the app (`relative`), so it does not scroll with the page; the board keeps its width under it. */}
      {peekItem && <aside aria-label="Work item peek" className="absolute top-12 right-0 bottom-0 z-20 flex w-[min(32rem,100%)] flex-col overflow-y-auto overscroll-contain border-l border-border bg-background shadow-2xl">
        <ItemPage key={`peek:${peekItem.id}`} api={api} projectId={project.id} itemId={peekItem.id} mode="peek" editRequest={editRequestItemId === peekItem.id ? editRequest : null}
          onClosePeek={() => setPeekId(null)} onOpenFull={() => go({ page: "item", projectId: project.id, itemId: peekItem.id })}
          onChanged={refreshBoard} onQueueCancel={queueCancel} />
      </aside>}
      {pendingCancels.length > 0 && <div role="status" aria-live="polite" className="fixed right-4 bottom-4 z-40 flex max-w-sm flex-col gap-2 rounded-md border border-border bg-background p-3 shadow-lg">
        {pendingCancels.map((item) => <p key={item.id} className="flex items-center gap-3 text-sm">
          <span className="min-w-0 flex-1">Canceling “{item.title}” in 8 seconds.</span>
          <Button size="sm" variant="outline" onClick={() => undoCancel(item.id)}>Undo</Button>
        </p>)}
      </div>}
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
  const load = useCallback(() => api.dispatchSettings(projectId), [api, projectId]);
  const { value, error, reload, setValue } = useLoad(load);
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
      setValue(await api.saveDispatchSettings(projectId, body));
      setProblem(null);
    } catch (error) {
      setProblem(describe(error));
      reload();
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

export function ItemPage({ api, projectId, itemId, mode = "page", editRequest = null, onClosePeek, onOpenFull, onChanged, onQueueCancel }: {
  api: OrchestraApi;
  projectId: string;
  itemId: string;
  mode?: "page" | "peek";
  editRequest?: number | null;
  onClosePeek?: () => void;
  onOpenFull?: () => void;
  onChanged?: () => void;
  onQueueCancel?: (work: WorkItem) => void;
}) {
  const loadItem = useCallback(() => api.workItem(projectId, itemId), [api, projectId, itemId]);
  const loadProject = useCallback(() => api.project(projectId), [api, projectId]);
  const [dispatchKnown, setDispatchKnown] = useState(false);
  const loadDispatch = useCallback(async () => {
    try {
      const dispatch = await api.dispatchForItem(projectId, itemId);
      setDispatchKnown(true);
      return dispatch;
    } catch (error) {
      setDispatchKnown(true);
      throw error;
    }
  }, [api, projectId, itemId]);
  const item = useLoad(loadItem);
  const project = useLoad(loadProject);
  const loadMembers = useCallback(() => api.members(projectId), [api, projectId]);
  const members = useLoad(loadMembers);
  const loadComments = useCallback(() => api.workComments(projectId, itemId), [api, projectId, itemId]);
  const comments = useLoad(loadComments);
  const dispatch = useLoad(loadDispatch);
  const loadSessions = useCallback(() => api.workSessions(projectId, itemId), [api, projectId, itemId]);
  const linkedSessions = useLoad(loadSessions, mode === "page");
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState(false);
  useEffect(() => {
    if (mode === "peek" && editRequest !== null) setEditing(true);
  }, [editRequest, mode]);
  const refresh = () => { item.reload(); project.reload(); dispatch.reload(); comments.reload(); linkedSessions.reload(); onChanged?.(); };
  const run = async (action: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await action();
      setProblem(null);
    } catch (error) {
      setProblem(describe(error));
    } finally {
      setBusy(false);
      refresh();
    }
  };

  const boardHref = `#/projects/${encodeURIComponent(projectId)}/work`;
  const backToBoard = <a href={boardHref} aria-label="Back to work board" className="flex size-10 items-center justify-center rounded-md hover:bg-accent"><ArrowLeft className="size-5" /></a>;
  const closePeek = <button type="button" aria-label="Close work item peek" title="Close (Esc)" onClick={onClosePeek} className="flex size-8 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"><X className="size-4" /></button>;
  if (item.error || project.error) {
    const message = item.error ?? project.error;
    if (mode === "peek") return <div className="flex flex-col">
      <header className="flex items-center gap-2 border-b border-border px-4 py-3">
        <h2 className="flex-1 font-semibold">Work item</h2>
        {closePeek}
      </header>
      <div className="px-4 py-3"><Problem message={message} /></div>
    </div>;
    return <div className="flex flex-col">
      <PageHeader title="Work item" sub={<a href={boardHref} className="hover:text-foreground hover:underline">Back to work board</a>} back={backToBoard} />
      <div className="py-4"><Problem message={message} /></div>
    </div>;
  }
  if (!item.value || !project.value) return <LoadingState label="Loading item…" className="text-sm" />;
  const work = item.value as WorkItemDetail;
  const writable = project.value.state === "active" && allows(project.value.role, "write");
  const held = dispatch.value?.state === "held";
  const live = !!dispatch.value && dispatch.value.state !== "settled";
  const asking = dispatch.value?.state === "active" && dispatch.value.openRequests.length > 0;
  const heldHint = held ? heldReasonText(dispatch.value?.result ?? null) : null;
  const memberList = members.value ?? [];
  const recorder = work.submission?.kind === "external" ? personLabel(work.submission.ref, memberList) : undefined;
  const note = work.submission?.kind === "external" ? recordNote(comments.value, work.submission.ref) : null;
  const open = work.state !== "done" && work.state !== "cancelled";
  const editor = <WorkItemEditor work={work} busy={busy} onCancel={() => setEditing(false)}
    onSave={(input) => void run(async () => { await api.updateWorkItem(projectId, itemId, { expectedVersion: work.version, ...input }); setEditing(false); })} />;
  const stateBadge = <Badge tone={work.state === "done" ? "ok" : work.state === "cancelled" ? "neutral" : "outline"}>{WORK_STATE_LABELS[work.state]}</Badge>;
  const sessionBadge = dispatch.value && <Badge tone={held || asking ? "warn" : dispatch.value.state === "settled" ? "neutral" : "outline"}>{dispatch.value.state === "requested" ? "Starting" : asking ? "Waiting for your answer" : dispatch.value.state === "active" ? "Running" : dispatch.value.state === "retry_wait" ? "Waiting to retry" : dispatch.value.state === "held" ? "Failed" : "Ended"}</Badge>;
  const submissionSection = work.submission && <section className={SECTION}>
    <h3 className={HEADING}>{work.submission.kind === "external" ? "Recorded" : "Submission"}</h3>
    <SubmissionLinks submission={work.submission} sandLink={api.sandLink(work.submission.ref)} recorder={recorder} compact={mode === "peek"} />
    {note && <p className="whitespace-pre-wrap break-words text-sm">{note}</p>}
  </section>;

  if (mode === "peek") {
    const oldSession = dispatch.value ? isOldSession(dispatch.value, work.submission) : false;
    const sessionBody = dispatch.value && <>
      <p className="text-xs text-muted-foreground">{dispatch.value.result ? `Result: ${dispatch.value.result}` : `${dispatch.value.tries} session attempt${dispatch.value.tries === 1 ? "" : "s"}`}</p>
      {asking && dispatch.value.sessionId && !api.sandSessionConfigured && <WaitingForAnswer api={api} sessionId={dispatch.value.sessionId} requests={dispatch.value.openRequests} who="The person who started the session" />}
      {dispatch.value.sessionId && api.sandSessionConfigured
        ? <SandSessionPanel api={api} sessionId={dispatch.value.sessionId} showRequests />
        : dispatch.value.sessionId && <p className="text-xs text-muted-foreground">This session cannot be opened here. {api.sandLink(dispatch.value.sessionId) && <a className="underline" href={api.sandLink(dispatch.value.sessionId)!} target="_blank" rel="noreferrer">Open in Sand</a>}</p>}
      {(writable && (held || live)) && <div className="flex flex-wrap gap-2">
        {writable && held && <Button size="sm" disabled={busy} onClick={() => void run(() => api.resumeDispatch(projectId, itemId))}>Resume session</Button>}
        {writable && live && <Button size="sm" variant="danger" disabled={busy} onClick={() => void run(() => api.cancelDispatch(projectId, itemId))}>Cancel session</Button>}
      </div>}
      {heldHint && <p className="text-xs text-danger">{heldHint}</p>}
    </>;
    return <div className="flex flex-col">
      <header className="sticky top-0 z-10 flex items-start gap-2 border-b border-border bg-background px-4 py-3">
        <div className="min-w-0 flex-1">
          <h2 className="break-words text-base leading-snug font-semibold">{work.title}</h2>
          <p className="mt-0.5 text-xs text-muted-foreground">{project.value.name}</p>
        </div>
        {stateBadge}
        <Button size="sm" variant="ghost" className="h-8 px-2 text-xs" title="Open full item (Enter)" onClick={onOpenFull}>Open full item</Button>
        {closePeek}
      </header>
      <div className="flex flex-col divide-y divide-border px-4">
        {submissionSection}
        <section className={SECTION}>
          <h3 className={HEADING}>Brief</h3>
          {editing ? editor : <p className="whitespace-pre-wrap break-words text-sm text-muted-foreground">{work.description || "No description."}</p>}
          {work.priority !== 0 && <p className="text-xs text-muted-foreground">priority {work.priority}</p>}
          <Problem message={problem} />
          {writable && !editing && open && <div className="flex flex-wrap gap-2">
            {work.state === "proposed" && <Button size="sm" variant="outline" disabled={busy} onClick={() => void run(() => api.promoteWorkItem(projectId, itemId, work.version))}>Promote</Button>}
            {work.state === "ready" && !dispatch.value && dispatchKnown && api.dispatchEnabled && <Button size="sm" disabled={busy} onClick={() => void run(() => api.startDispatch(projectId, itemId))}>Start session</Button>}
            {work.state === "in_review" && <>
              <Button size="sm" variant="outline" disabled={busy} onClick={() => void run(() => api.completeWorkItem(projectId, itemId, work.version))}>Done</Button>
              <Button size="sm" variant="ghost" disabled={busy} onClick={() => void run(() => api.returnWorkItem(projectId, itemId, work.version))}>Return</Button>
            </>}
            <Button variant="outline" size="sm" disabled={busy} onClick={() => setEditing(true)}>Edit</Button>
            <Button variant="ghost" size="sm" disabled={busy} onClick={() => onQueueCancel ? onQueueCancel(work) : void run(() => api.cancelWorkItem(projectId, itemId, work.version))}>Cancel work item</Button>
          </div>}
        </section>
        {oldSession && dispatch.value
          ? <details className={`${SECTION} group/session`}>
            <summary className="flex cursor-pointer list-none items-center gap-2 text-sm font-semibold">
              <span className="text-muted-foreground transition-transform group-open/session:rotate-90" aria-hidden="true">›</span>
              <span className="flex-1">Earlier session</span>{sessionBadge}
            </summary>
            <div className="flex flex-col gap-2 pt-2">{sessionBody}</div>
          </details>
          : <section className={SECTION}>
            <div className="flex items-center justify-between gap-2"><h3 className={HEADING}>Session</h3>{sessionBadge}</div>
            <Problem message={dispatch.error} />
            {sessionBody}
            {!dispatch.value && dispatchKnown && <p className="text-xs text-muted-foreground">No session has started yet.</p>}
          </section>}
      </div>
    </div>;
  }

  return (
    <div className="flex flex-col">
      <PageHeader title={work.title} sub={<a href={boardHref} className="hover:text-foreground hover:underline">{project.value.name} · Work board</a>}
        actions={stateBadge} back={backToBoard} />
      <div className="flex flex-col divide-y divide-border">
        {submissionSection}
        <section className={SECTION}>
          <h2 className={HEADING}>Brief</h2>
          {editing
            ? editor
            : <p className="whitespace-pre-wrap text-sm text-muted-foreground">{work.description || "No description. The description is the brief of a session: add one before you start a session."}</p>}
          {work.priority !== 0 && <p className="text-xs text-muted-foreground">priority {work.priority}</p>}
          <Problem message={problem} />
          {writable && !editing && <div className="flex flex-wrap gap-2">
            {work.state === "in_review" && <>
              <Button variant="outline" size="sm" title="Done (on production)" disabled={busy} onClick={() => void run(() => api.completeWorkItem(projectId, itemId, work.version))}>Done</Button>
              <Button variant="ghost" size="sm" disabled={busy} onClick={() => void run(() => api.returnWorkItem(projectId, itemId, work.version))}>Return</Button>
            </>}
            {linkedSessions.value && linkedSessions.value.length > 0 && (work.state === "ready" || work.state === "in_work") && work.claimHolder === null &&
              <Button size="sm" variant="outline" disabled={busy} onClick={() => void run(() => api.reviewSessionWork(projectId, itemId, work.version))}>Move to In review</Button>}
            {open && <Button variant="outline" size="sm" disabled={busy} onClick={() => setEditing(true)}>Edit</Button>}
            {open && <Button variant="ghost" size="sm" disabled={busy} onClick={() => void run(() => api.cancelWorkItem(projectId, itemId, work.version))}>Cancel work item</Button>}
          </div>}
        </section>

        <section className={SECTION}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className={HEADING}>Session</h2>
            {sessionBadge}
          </div>
          <Problem message={dispatch.error} />
          {dispatch.value && <>
            <p className="text-xs text-muted-foreground">{dispatch.value.result ? `Result: ${dispatch.value.result}` : `${dispatch.value.tries} session attempt${dispatch.value.tries === 1 ? "" : "s"}`} · requested by <span>{requesterLabel(dispatch.value.requestedBy, memberList)}</span></p>
            {dispatch.value.nextAt && <p className="text-xs text-muted-foreground">Retry after {new Date(dispatch.value.nextAt).toLocaleString()}.</p>}
            {asking && dispatch.value.sessionId && <WaitingForAnswer api={api} sessionId={dispatch.value.sessionId} requests={dispatch.value.openRequests} who="The person who started the session" />}
            {dispatch.value.runs.length > 0
              ? <ul className="flex flex-col text-xs">
                {dispatch.value.runs.map((run) => <li key={run.try} className="flex flex-wrap items-center gap-2 py-1">
                  <span>Try {run.try}</span><code className="min-w-0 flex-1 truncate text-muted-foreground">{run.sessionId}</code>
                  <span className="text-muted-foreground">{run.endCode ?? "running"}</span>
                  {api.sandLink(run.sessionId) && <a className="underline" href={api.sandLink(run.sessionId)!} target="_blank" rel="noreferrer">Sand console</a>}
                </li>)}
              </ul>
              : <p className="text-xs text-muted-foreground">No session has started yet.</p>}
            {dispatch.value.sessionId && api.sandSessionConfigured
              ? <SandSessionPanel api={api} sessionId={dispatch.value.sessionId} />
              : dispatch.value.sessionId && <p className="text-xs">Session <code>{dispatch.value.sessionId}</code>{api.sandLink(dispatch.value.sessionId) && <> · <a className="underline" href={api.sandLink(dispatch.value.sessionId)!} target="_blank" rel="noreferrer">Open in Sand console</a></>}</p>}
          </>}
          {!dispatch.value && dispatchKnown && <p className="text-xs text-muted-foreground">No session has started yet.</p>}
          {writable && !dispatch.value && dispatchKnown && work.state === "ready" && !api.dispatchEnabled &&
            <p className="text-xs text-muted-foreground">This Orchestra has no Sand connection, so it cannot start a session. The operator sets the Sand connection at the deploy.</p>}
          {writable && work.state === "proposed" && <p className="text-xs text-muted-foreground">A proposed item waits for a person. Promote it to Ready, then start a session.</p>}
          {heldHint && <p className="text-xs text-danger">{heldHint}</p>}
          {writable && <div className="flex flex-wrap gap-2">
            {!dispatch.value && dispatchKnown && work.state === "ready" && api.dispatchEnabled &&
              <Button size="sm" className="min-h-10" disabled={busy} onClick={() => void run(() => api.startDispatch(projectId, itemId))}>Start session</Button>}
            {work.state === "proposed" && <Button size="sm" variant="outline" className="min-h-10" disabled={busy} onClick={() => void run(() => api.promoteWorkItem(projectId, itemId, work.version))}>Promote</Button>}
            {dispatch.value && held && <Button size="sm" className="min-h-10" disabled={busy} onClick={() => void run(() => api.resumeDispatch(projectId, itemId))}>Resume session</Button>}
            {live && <Button size="sm" variant="danger" className="min-h-10" disabled={busy} onClick={() => void run(() => api.cancelDispatch(projectId, itemId))}>Cancel session</Button>}
          </div>}
        </section>

        <section className={SECTION}>
          <h2 className={HEADING}>Comments</h2>
          <Problem message={comments.error} />
          <ol className="flex flex-col divide-y divide-border">
            {comments.value?.map((comment) => {
              const author = personLabel(comment.author, memberList);
              return <li key={comment.id} className="flex flex-col gap-1 py-2 text-xs">
                <p className="whitespace-pre-wrap">{comment.text}</p>
                <p className="text-muted-foreground"><span title={author.full}>{author.text}</span> · {new Date(comment.createdAt).toLocaleString()}</p>
              </li>;
            })}
          </ol>
          {comments.value?.length === 0 && <p className="text-xs text-muted-foreground">No comments yet.</p>}
        </section>

        <section className={SECTION}>
          <h2 className={HEADING}>Session timeline</h2>
          <ol className="flex flex-col divide-y divide-border">
            <li className="py-1.5 text-xs"><span className="font-medium">Created</span><span className="ml-2 text-muted-foreground">{new Date(work.createdAt).toLocaleString()}</span></li>
            {linkedSessions.value?.map((link) => <LinkedSessionRow key={link.sessionId} api={api} projectId={projectId} link={link} />)}
            {linkedSessions.error && <li className="py-1.5 text-xs text-danger">Session links could not be loaded: {linkedSessions.error}</li>}
          </ol>
        </section>

        <section className={SECTION}>
          <h2 className={HEADING}>Work history</h2>
          <ol className="flex flex-col divide-y divide-border">
            {work.transitions.map((transition, index) => <li key={`${transition.at}:${index}`} className="flex flex-wrap gap-2 py-1.5 text-xs">
              <span>{transition.from ? WORK_STATE_LABELS[transition.from] : "Created"} → {WORK_STATE_LABELS[transition.to]}</span><span className="text-muted-foreground">{workCauseText(transition.cause)}</span><span className="ml-auto text-muted-foreground">{relTime(Date.parse(transition.at))}</span>
            </li>)}
          </ol>
        </section>
      </div>
    </div>
  );
}

/** One level of sections: a heading and a thin divider between sections (the parent's `divide-y`), no box in a box. */
const SECTION = "flex flex-col gap-2 py-4";
const HEADING = "text-sm font-semibold";

function WorkItemEditor({ work, busy, onSave, onCancel }: {
  work: WorkItem; busy: boolean; onSave: (input: { title: string; description: string; priority: number }) => void; onCancel: () => void;
}) {
  const [title, setTitle] = useState(work.title);
  const [description, setDescription] = useState(work.description);
  const [priority, setPriority] = useState(String(work.priority));
  const priorityValue = Number(priority);
  const valid = title.trim().length > 0 && Number.isInteger(priorityValue) && priorityValue >= -1000 && priorityValue <= 1000;
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (valid) onSave({ title: title.trim(), description, priority: priorityValue });
  };
  return (
    <form onSubmit={submit} className="flex flex-col gap-2">
      <Label htmlFor="work-title">Title</Label>
      <Input id="work-title" autoFocus maxLength={200} value={title} onChange={(event) => setTitle(event.target.value)} />
      <Label htmlFor="work-description">Description (the brief of a session)</Label>
      <Textarea id="work-description" rows={8} maxLength={16 * 1024} value={description} onChange={(event) => setDescription(event.target.value)} />
      <Label htmlFor="work-priority">Priority (-1000 to 1000)</Label>
      <Input id="work-priority" type="number" min={-1000} max={1000} step={1} className="w-32" value={priority} onChange={(event) => setPriority(event.target.value)} />
      <div className="flex gap-2">
        <Button type="submit" size="sm" disabled={busy || !valid}>Save</Button>
        <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={onCancel}>Cancel</Button>
      </div>
    </form>
  );
}

function LinkedSessionRow({ api, projectId, link }: { api: OrchestraApi; projectId: string; link: SessionWorkLink }) {
  const loadSnapshot = useCallback(async () => {
    if (!api.sandSessionConfigured) return null;
    try { return await api.sandSession(link.sessionId) ?? null; } catch { return null; }
  }, [api, link.sessionId]);
  const { value: snapshot } = useLoad(loadSnapshot, api.sandSessionConfigured);
  const session = snapshot?.session;
  return (
    <li className="flex flex-wrap items-center gap-2 py-1.5 text-xs">
      <span>{link.role} · {session ? `Sand ${session.status}` : "Sand status unavailable"}</span>
      <span className="text-muted-foreground">{link.sandboxName} · {relTime(Date.parse(link.linkedAt))}</span>
      {session?.config.model && <span className="text-muted-foreground">{session.config.model}</span>}
      {session?.branch && <span className="font-mono text-muted-foreground">branch {session.branch}</span>}
      {session?.reportedRepos && session.reportedRepos.length > 0 && <span className="text-muted-foreground">reported {session.reportedRepos.join(", ")}</span>}
      <a className="ml-auto underline" href={`#/projects/${encodeURIComponent(projectId)}/sessions/${encodeURIComponent(link.sessionId)}`}>Open in Orchestra</a>
    </li>
  );
}

function SandSessionPanel({ api, sessionId, showRequests = false }: { api: OrchestraApi; sessionId: string; showRequests?: boolean }) {
  const [token, setToken] = useState<string | null | undefined>(undefined);
  const [snapshot, setSnapshot] = useState<SessionSnapshot | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [load, setLoad] = useState(0);
  const reload = useCallback(() => setLoad((value) => value + 1), []);
  useEffect(() => {
    let active = true;
    api.sandToken().then((value) => { if (active) setToken(value); }, (failure) => { if (active) { setError(describe(failure)); setToken(null); } });
    return () => { active = false; };
  }, [api]);
  useEffect(() => {
    if (!token) return;
    let active = true;
    api.sandSession(sessionId).then((value) => {
      if (!active) return;
      if (!value) setError("Sand did not return this session.");
      else { setSnapshot(value); setError(null); }
    }, (failure) => { if (active) setError(describe(failure)); });
    return () => { active = false; };
  }, [api, sessionId, token, load]);
  if (token === undefined) return <LoadingState label="Checking Sand sign-in…" />;
  if (!token) return <div className="flex flex-col gap-2"><p className="text-xs text-muted-foreground">Sign in to Sand with your own account to view this live session.</p><Button size="sm" className="w-fit" onClick={() => void api.connectSand().catch((failure) => setError(describe(failure)))}>Sign in to Sand</Button><Problem message={error} /></div>;
  if (error && !snapshot) return <div className="flex flex-col gap-2"><Problem message={error} /><Button size="sm" variant="outline" className="w-fit" onClick={reload}>Reload session</Button></div>;
  if (!snapshot) return <LoadingState label="Loading Sand session…" />;
  return <div className="flex min-h-0 flex-col gap-2"><p className="text-xs text-muted-foreground">Live Sand session · {snapshot.session.status}</p><LiveSandTranscript api={api} snapshot={snapshot} onResync={reload} showRequests={showRequests} /></div>;
}

function LastAgentMessage({ store }: { store: SessionStore }) {
  useSyncExternalStore(store.subscribeList, () => store.ids);
  const latest = latestAgentMessage(store.items.values());
  const subscribe = useCallback((changed: () => void) => latest ? store.subscribeItem(latest.id, changed) : () => {}, [store, latest?.id]);
  useSyncExternalStore(subscribe, () => latest ? store.itemVersion(latest.id) : 0);
  return <p className="line-clamp-4 whitespace-pre-wrap break-words text-xs text-muted-foreground">{latest ? store.text(latest.id) : "No agent message yet."}</p>;
}

function LiveSandTranscript({ api, snapshot, onResync, showRequests = false }: { api: OrchestraApi; snapshot: SessionSnapshot; onResync: () => void; showRequests?: boolean }) {
  const store = useMemo(() => new SessionStore(snapshot), [snapshot]);
  const [showTranscript, setShowTranscript] = useState(false);
  const [requestError, setRequestError] = useState<string | null>(null);
  useSyncExternalStore(store.subscribeMeta, () => store.metaVersion);
  useEffect(() => api.subscribeSand(snapshot.session.id, store.lastSeq, (event: StreamEvent) => {
    if (event.type === "resync") onResync();
    else store.apply(event);
  }), [api, snapshot.session.id, store, onResync]);
  const answerRequest = (requestId: string, decision: RequestDecision) => {
    void api.sandAnswerRequest(snapshot.session.id, requestId, decision).then(
      () => setRequestError(null),
      (failure) => setRequestError(describe(failure)),
    );
  };
  return <div className="flex min-h-0 flex-col gap-2">
    {showRequests && store.requests.map((request) => <RequestCard key={request.id} req={request} onAnswer={(decision) => answerRequest(request.id, decision)} />)}
    {requestError && <Problem message={requestError} />}
    <div className="flex flex-col gap-1">
      <p className="text-xs font-medium">Last agent message</p>
      <LastAgentMessage store={store} />
      <Button type="button" size="sm" variant="ghost" className="-ml-2 w-fit" aria-expanded={showTranscript} aria-controls="live-session-transcript" onClick={() => setShowTranscript((visible) => !visible)}>
        {showTranscript ? "Hide the transcript" : "Show the transcript"}
      </Button>
    </div>
    {showTranscript && <div id="live-session-transcript" className="h-[32rem] min-h-64"><Transcript store={store} /></div>}
  </div>;
}

export function SettingsPage({ api, me, onSignOut }: { api: OrchestraApi; me: Me; onSignOut: () => void }) {
  const [sand, setSand] = useState<{ silent: boolean; connected: boolean; error: string | null }>();
  const [signInError, setSignInError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    void Promise.all([api.silentSandToken(), api.sandAvailable()]).then(([silentToken, connected]) => {
      if (live) setSand({ silent: silentToken !== null, connected, error: null });
    }, (failure: unknown) => {
      if (live) setSand({ silent: false, connected: false, error: describe(failure) });
    });
    return () => { live = false; };
  }, [api]);
  return (
    <SettingsPageFrame appName="Orchestra" version={__APP_VERSION__} baseUrl={import.meta.env.BASE_URL}
      back={<a href="#/" aria-label="Back to sessions" className="flex size-10 items-center justify-center rounded-md hover:bg-accent"><ArrowLeft className="size-5" /></a>}
      accountContent={<div className="space-y-3"><dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-[13px]"><dt className="text-muted-foreground">Name</dt><dd>{me.login}</dd></dl><SettingsSignOutButton onSignOut={onSignOut} /></div>}>
      <SettingsSection title="Sand connection">
        {sand ? <p className="text-[13px]">{sand.connected ? "Connected" : "Not connected"}</p> : <LoadingState label="Checking Sand connection…" />}
        {(sand?.error || signInError) && <ErrorState>{signInError ?? sand?.error}</ErrorState>}
        {sand && !sand.silent && api.sandSessionConfigured && <Button className="min-h-10" onClick={() => void api.connectSand().catch((failure: unknown) => setSignInError(describe(failure)))}><LogIn />Sign in to Sand</Button>}
      </SettingsSection>
    </SettingsPageFrame>
  );
}
