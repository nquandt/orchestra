// The start page (`#/`, and `#/new-thread[/{project}]` with the project preselected): one composer to start a thread
// with a project lead, then what waits for the person and their recent threads. Its own chunk (React.lazy).
import { useEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent, type RefObject } from "react";
import { useQuery } from "@tanstack/react-query";
import type { LeadThread, LeadThreadKind, Project } from "@orchestra/orchestra-contract";
import { ArrowUp, Box, ChevronDown, Zap } from "lucide-react";
import { KeyCap } from "@orchestra/ui-session/components/ui/key-cap.tsx";
import { ErrorState } from "@orchestra/ui-session/components/app-state.tsx";
import { ModelSelect } from "@orchestra/ui-session/components/model-select.tsx";
import { Menu, MenuItem } from "@orchestra/ui-session/components/ui/menu.tsx";
import { Status, type StatusState } from "@orchestra/ui-session/components/ui/status.tsx";
import { relTime } from "@orchestra/ui-session/lib/utils.ts";
import { describe, type OrchestraApi } from "./api.ts";
import { chatRowKey } from "./chat-view-model.ts";
import { DelayedPending, Problem } from "./pending.tsx";
import { PageColumn, PageHeader } from "./layout.tsx";
import { pageWidth } from "./layout-model.ts";
import { leadSettingsQuery, meQuery, modelsQuery, needsYouQuery, reposQuery, useCreateThread, useSaveLeadSettings } from "./queries.ts";
import { requestKindText } from "./requests.tsx";
import { go } from "./route.ts";
import { leadThreadDisplayTitle, leadThreadStatus, leadThreadTitleFromGoal } from "./session-list-model.ts";
import { threadKindLabel } from "./thread-kind.ts";
import {
  firstNameFromLogin, lastUsedProjectId, moveHighlight, projectLabel, recentThreads, repoCountText, repoSummary,
  slashRowCount, slashState, startProjectId, waitingThreads, writableProjects, type SlashState, type StartCommandName,
  type WaitingThread,
} from "./start-page-model.ts";
import type { ThreadListContext } from "./thread-list.tsx";

export function StartPage({ api, projects, projectsError, personId, routeProjectId, threads, focusComposerRequest = null, onComposerFocusHandled }: {
  api: OrchestraApi;
  projects: Project[] | null;
  projectsError: string | null;
  personId: string;
  /** The project of `#/new-thread/{project}`. */
  routeProjectId?: string;
  /** The thread data of the shell (the sidebar, My threads and this page read one cache). */
  threads: ThreadListContext;
  focusComposerRequest?: number | null;
  onComposerFocusHandled?: (request: number) => void;
}) {
  const writable = useMemo(() => writableProjects(projects ?? []), [projects]);
  const lastUsed = lastUsedProjectId(threads.data.orderedThreads, personId);
  // The person's pick wins; until they pick, the default follows the route, the last used project and the Workspace.
  const [pickedProjectId, setPickedProjectId] = useState<string | null>(null);
  const defaultProjectId = startProjectId(projects ?? [], routeProjectId, lastUsed);
  const projectId = pickedProjectId && writable.some((candidate) => candidate.id === pickedProjectId) ? pickedProjectId : defaultProjectId;
  const project = writable.find((candidate) => candidate.id === projectId) ?? null;
  const projectsById = useMemo(() => new Map((projects ?? []).map((candidate) => [candidate.id, candidate])), [projects]);
  const me = useQuery(meQuery(api));
  const firstName = firstNameFromLogin(me.data?.login);

  const needsYou = useQuery(needsYouQuery(api));
  const hiddenThreadIds = useMemo(() => new Set(threads.data.orderedThreads.filter((thread) => threads.hiddenKeys.has(chatRowKey(thread))).map((thread) => thread.id)), [threads]);
  const waiting = waitingThreads(needsYou.data ?? [], hiddenThreadIds);
  const recent = recentThreads(threads.data.orderedThreads.filter((thread) => !hiddenThreadIds.has(thread.id)), new Set(waiting.map((row) => row.threadId)));
  const noThreads = threads.data.loaded && !threads.data.loadError && needsYou.data !== undefined && waiting.length === 0 && recent.length === 0;

  const [draft, setDraft] = useState("");
  const promptRef = useRef<HTMLTextAreaElement>(null);

  return (
    <div className="flex h-full min-h-0 flex-col">
      <PageHeader width="wide" title={<span className="text-[13px] leading-5 font-medium tracking-normal">New thread</span>} />
      <PageColumn width={pageWidth("home")} className="flex flex-col px-6 pt-[104px] pb-12">
        <h1 className="mb-6 text-center text-[22px] leading-7 font-medium tracking-tight">What should we work on{firstName ? `, ${firstName}` : ""}?</h1>
        <Problem message={projectsError} />
        {!projects && !projectsError && <DelayedPending label="Loading projects…" />}
        {projects && writable.length === 0 && <p className="text-center text-sm text-muted-foreground">You need write access to an active project to start a thread.</p>}
        {projects && writable.length > 0 && <Composer api={api} projects={writable} project={project} personId={personId}
          draft={draft} setDraft={setDraft} promptRef={promptRef} onPickProject={setPickedProjectId}
          focusComposerRequest={focusComposerRequest} onComposerFocusHandled={onComposerFocusHandled} />}

        {(waiting.length > 0 || recent.length > 0) && <div className="mt-12 flex flex-col gap-8">
          {waiting.length > 0 && <section aria-labelledby="start-waiting">
            <div className="flex h-8 items-center gap-2 border-b border-border px-3">
              <h2 id="start-waiting" className="type-body font-medium">Waiting for you</h2>
              <span className="type-meta tabular-nums">{waiting.length}</span>
            </div>
            <ul>{waiting.map((row) => <WaitingRow key={row.threadId} row={row} project={projectsById.get(row.projectId)} projectName={threads.projectNames.get(row.projectId)} />)}</ul>
          </section>}
          {recent.length > 0 && <section aria-labelledby="start-recent">
            <div className="flex h-8 items-center border-b border-border px-3">
              <h2 id="start-recent" className="type-body font-medium">Recent</h2>
            </div>
            <ul>{recent.map((thread) => <RecentRow key={thread.id} thread={thread} context={threads} projectName={threads.projectNames.get(thread.projectId)} />)}</ul>
          </section>}
        </div>}
        {noThreads && <p className="mt-12 text-center type-meta">No threads yet.</p>}
      </PageColumn>
    </div>
  );
}

function WaitingRow({ row, project, projectName }: { row: WaitingThread; project: Project | undefined; projectName: string | undefined }) {
  const since = Date.parse(row.since);
  const displayProjectName = project ? projectLabel(project) : projectName ?? "Project";
  const projectMark = project ?? { name: displayProjectName, kind: "project" as const };
  return (
    <li>
      <a href={`#/projects/${encodeURIComponent(row.projectId)}/threads/${encodeURIComponent(row.threadId)}`}
        className="focus-inset grid h-9 min-w-0 grid-cols-[14px_minmax(0,1fr)_80px_64px_88px] items-center gap-3 border-b border-border px-3 text-[13px] hover:bg-accent/60 max-sm:grid-cols-[14px_minmax(0,1fr)_88px]">
        <Status state="needsYou" label="Needs you" glyphOnly />
        <span className="min-w-0 truncate"><span className="font-medium">{row.title}</span><span className="ml-2 text-faint">The {row.child ? "child session" : "lead"} asks {requestKindText(row.requestKind)}</span></span>
        <span className="flex min-w-0 items-center gap-1.5 truncate text-xs text-faint max-sm:hidden"><ProjectMark project={projectMark} /><span className="truncate">{displayProjectName}</span></span>
        <time className="w-16 text-right text-xs text-faint max-sm:hidden" dateTime={row.since}>{Number.isFinite(since) ? relTime(since) : ""}</time>
        <Status state="needsYou" label="Needs you" className="w-[88px] justify-end" />
      </a>
    </li>
  );
}

function RecentRow({ thread, context, projectName }: { thread: LeadThread; context: ThreadListContext; projectName: string | undefined }) {
  const status = startStatus(thread, context);
  const title = leadThreadDisplayTitle(thread.title, context.data.titleSummaries.get(thread.id) ?? null);
  const preview = context.preview?.key === chatRowKey(thread) ? context.preview.text : thread.initialPrompt ?? context.data.titleSummaries.get(thread.id) ?? "";
  const normalizedPreview = preview.replace(/\s+/g, " ").trim();
  const summary = normalizedPreview && normalizedPreview !== title
    ? normalizedPreview.length > 84 ? `${normalizedPreview.slice(0, 81).trimEnd()}…` : normalizedPreview
    : threadKindLabel(thread);
  const timestamp = Date.parse(thread.lastActivityAt);
  const activityTime = Number.isFinite(timestamp) ? relTime(timestamp) : thread.lastActivityAt;
  const displayProjectName = projectName ?? "Project";
  const project = { name: displayProjectName, kind: "project" as const };

  return (
    <li>
      <a href={`#/projects/${encodeURIComponent(thread.projectId)}/threads/${encodeURIComponent(thread.id)}`}
        aria-label={`${title}, ${status.label}, ${threadKindLabel(thread)} thread, ${displayProjectName}`}
        title={`${title} · ${status.label}`} data-chat-row={chatRowKey(thread)}
        onPointerEnter={() => context.onPrefetch(thread)}
        onFocus={() => { context.onPrefetch(thread); context.onRowFocus(thread, title); }}
        onBlur={(event) => context.onRowBlur(thread, event.relatedTarget)}
        className="focus-inset grid h-9 min-w-0 grid-cols-[14px_minmax(0,1fr)_80px_64px_88px] items-center gap-3 border-b border-border px-3 text-[13px] hover:bg-accent/60 max-sm:grid-cols-[14px_minmax(0,1fr)_88px]">
        <Status state={status.state} label={status.label} glyphOnly />
        <span className="min-w-0 truncate"><span className="font-medium">{title}</span><span className="ml-2 text-faint">{summary}</span></span>
        <span className="flex min-w-0 items-center gap-1.5 truncate text-xs text-faint max-sm:hidden"><ProjectMark project={project} /><span className="truncate">{displayProjectName}</span></span>
        <time className="w-16 text-right text-xs text-faint max-sm:hidden" dateTime={thread.lastActivityAt}>{activityTime}</time>
        <Status state={status.state} label={status.label} className="w-[88px] justify-end" />
      </a>
    </li>
  );
}

function startStatus(thread: LeadThread, context: ThreadListContext): { state: StatusState; label: string } {
  const status = leadThreadStatus(thread, context.data.unavailableSessionIds, context.data.sessionStates);
  switch (status) {
    case "Needs you": return { state: "needsYou", label: status };
    case "Running": return { state: "running", label: status };
    case "Failed": return { state: "failed", label: status };
    case "Cannot open": return { state: "failed", label: status };
    case "Idle": {
      const session = thread.sessionId ? context.data.sessionStates.get(thread.sessionId) : null;
      return thread.state === "archived" || session?.status === "archived"
        ? { state: "done", label: "Done" }
        : { state: "settled", label: "Settled" };
    }
  }
}
const CHIP = "inline-flex h-7 max-w-56 items-center gap-1.5 rounded-md px-1.5 text-[13px] hover:bg-field-hover disabled:opacity-50";

function Composer({ api, projects, project, personId, draft, setDraft, promptRef, onPickProject, focusComposerRequest, onComposerFocusHandled }: {
  api: OrchestraApi;
  projects: Project[];
  project: Project | null;
  personId: string;
  draft: string;
  setDraft: (draft: string) => void;
  promptRef: RefObject<HTMLTextAreaElement | null>;
  onPickProject: (projectId: string) => void;
  focusComposerRequest: number | null;
  onComposerFocusHandled?: (request: number) => void;
}) {
  const projectId = project?.id ?? "";
  const createThread = useCreateThread(api);
  const lead = useQuery({ ...leadSettingsQuery(api, projectId), enabled: Boolean(project) });
  const models = useQuery(modelsQuery(api, "omp"));
  const repos = useQuery({ ...reposQuery(api, projectId), enabled: Boolean(project) });
  const saveLead = useSaveLeadSettings(api, projectId);
  const [title, setTitle] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [highlight, setHighlight] = useState(0);
  const [popoverClosed, setPopoverClosed] = useState(false);
  const [kindOverride, setKindOverride] = useState<{ projectId: string; value: LeadThreadKind } | null>(null);
  const [thinkingOverride, setThinkingOverride] = useState<{ projectId: string; model: string; value: string } | null>(null);

  useEffect(() => {
    if (focusComposerRequest == null || !promptRef.current) return;
    promptRef.current.focus();
    onComposerFocusHandled?.(focusComposerRequest);
  }, [focusComposerRequest, onComposerFocusHandled, promptRef]);

  // The model is a setting of the person's lead in the project: the owner of the lead can change it.
  const leadSettings = lead.data && lead.data.ownerUserId === personId ? lead.data : null;
  const modelChoices = models.data?.models ?? [];
  const canSetModel = leadSettings !== null && modelChoices.length > 0;
  const supportsThreadDefaults = leadSettings?.defaultKind !== undefined;
  const selectedKind = (kindOverride?.projectId === projectId ? kindOverride.value : leadSettings?.defaultKind) ?? "quick";
  const selectedModel = leadSettings?.model ?? models.data?.default ?? "";
  const modelChoice = modelChoices.find((choice) => choice.id === selectedModel);
  const thinkingLevels = supportsThreadDefaults ? modelChoice?.thinkingLevels ?? modelChoice?.effortLevels ?? [] : [];
  const selectedThinking = thinkingOverride?.projectId === projectId && thinkingOverride.model === selectedModel && thinkingLevels.includes(thinkingOverride.value)
    ? thinkingOverride.value
    : leadSettings?.defaultThinking && thinkingLevels.includes(leadSettings.defaultThinking)
      ? leadSettings.defaultThinking
      : "";
  const slash = popoverClosed ? null : slashState(draft, { projects, models: canSetModel ? modelChoices : null });
  const rows = slash ? slashRowCount(slash) : 0;
  const active = Math.min(highlight, Math.max(0, rows - 1));
  const sending = createThread.isPending;
  const summary = repos.data ? repoSummary(repos.data) : null;

  const changeDraft = (next: string) => {
    setDraft(next);
    setHighlight(0);
    setPopoverClosed(false);
  };
  const saveModel = async (model: string) => {
    if (!leadSettings || saveLead.isPending) return;
    setError(null);
    try { await saveLead.mutateAsync({ autoStart: leadSettings.autoStart, model, expectedVersion: leadSettings.version }); }
    catch (failure) { setError(describe(failure)); }
  };
  const runCommand = (name: StartCommandName) => {
    if (name === "/new") {
      changeDraft("");
      setTitle("");
      setError(null);
      return;
    }
    changeDraft(`${name} `);
  };
  const pick = (state: SlashState, index: number) => {
    if (state.kind === "commands") {
      const command = state.items[index];
      if (command) runCommand(command.name);
    } else if (state.kind === "projects") {
      const picked = state.items[index];
      if (!picked) return;
      onPickProject(picked.id);
      changeDraft("");
    } else if (state.kind === "models") {
      const picked = state.items[index];
      if (!picked) return;
      void saveModel(picked.id);
      changeDraft("");
    } else if (state.title) {
      setTitle(state.title);
      changeDraft("");
    }
    promptRef.current?.focus();
  };

  const send = async (event?: FormEvent) => {
    event?.preventDefault();
    const prompt = draft.trim();
    if (!project || !prompt || sending) return;
    setError(null);
    try {
      // The new fields are sent only when the server returned project defaults; older strict servers keep the old request.
      const thread = await createThread.mutateAsync({ projectId: project.id, input: {
        clientThreadId: crypto.randomUUID(),
        title: title.trim() || leadThreadTitleFromGoal(prompt),
        prompt,
        ...(supportsThreadDefaults ? { kind: selectedKind, ...(selectedThinking ? { thinking: selectedThinking } : {}) } : {}),
      } });
      go({ page: "thread", projectId: thread.projectId, threadId: thread.id });
    } catch (failure) {
      setError(describe(failure));
    }
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (slash) {
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        setHighlight(moveHighlight(active, rows, event.key === "ArrowDown" ? 1 : -1));
        return;
      }
      if ((event.key === "Enter" && !event.shiftKey) || event.key === "Tab") {
        event.preventDefault();
        pick(slash, active);
        return;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        setPopoverClosed(true);
        return;
      }
    }
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      void send();
    }
  };

  return (
    <form onSubmit={(event) => void send(event)} className="relative flex flex-col gap-2">
      {error && <ErrorState>{error}</ErrorState>}
      <div className="flex flex-col rounded-lg border border-input bg-field px-3 pt-3 pb-2 field-focus">
        {title && <div className="mb-1 flex min-w-0 items-center gap-2 text-xs text-muted-foreground">
          <span className="min-w-0 truncate">Name: <span className="text-foreground">{title}</span></span>
          <button type="button" className="rounded px-1 hover:bg-field-hover" aria-label="Remove the name" onClick={() => setTitle("")}>×</button>
        </div>}
        <label className="sr-only" htmlFor="start-prompt">Describe a task or ask a question</label>
        <textarea ref={promptRef} id="start-prompt" value={draft} rows={3} maxLength={16 * 1024} disabled={sending}
          onChange={(event) => changeDraft(event.target.value)} onKeyDown={onKeyDown}
          role={slash ? "combobox" : undefined} aria-expanded={slash ? true : undefined} aria-controls={slash ? "start-commands" : undefined}
          aria-activedescendant={slash ? `start-command-${active}` : undefined}
          placeholder="Describe a task or ask a question"
          className="min-h-16 w-full resize-none bg-transparent text-[13px] leading-5 placeholder:text-faint" />
        <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
          <Menu align="start" trigger={({ toggle, open }) => (
            <button type="button" onClick={toggle} aria-haspopup="menu" aria-expanded={open} disabled={sending}
              className={CHIP} title="The project of the thread">
              <ProjectMark project={project} />
              <span className="truncate">{project ? projectLabel(project) : "Choose a project"}</span>
              <ChevronDown className="size-3 shrink-0 text-muted-foreground" />
            </button>
          )}>
            {(close) => projects.map((candidate) => (
              <MenuItem key={candidate.id} onClick={() => { onPickProject(candidate.id); close(); promptRef.current?.focus(); }}
                hint={candidate.id === project?.id ? "Selected" : undefined}>
                <ProjectMark project={candidate} />{projectLabel(candidate)}
              </MenuItem>
            ))}
          </Menu>
          {supportsThreadDefaults && <Menu align="start" trigger={({ toggle, open }) => (
            <button type="button" onClick={toggle} aria-haspopup="menu" aria-expanded={open} disabled={sending} className={CHIP} title="Thread kind">
              {selectedKind === "quick" ? <Zap className="size-3.5 text-muted-foreground" /> : <Box className="size-3.5 text-muted-foreground" />}
              {selectedKind === "quick" ? "Quick thread" : "Work thread"}
              <ChevronDown className="size-3 shrink-0 text-muted-foreground" />
            </button>
          )}>
            {(close) => <>
              <MenuItem onClick={() => { setKindOverride({ projectId, value: "quick" }); close(); }} hint={selectedKind === "quick" ? "Selected" : undefined}><Zap />Quick thread</MenuItem>
              <MenuItem onClick={() => { setKindOverride({ projectId, value: "work" }); close(); }} hint={selectedKind === "work" ? "Selected" : undefined}><Box />Work thread</MenuItem>
            </>}
          </Menu>}
          {canSetModel && <label className={`${CHIP} relative text-foreground`} title="The model of your lead in this project">
            <span className="sr-only">Model</span>
            <ModelSelect value={leadSettings.model ?? undefined} models={modelChoices} disabled={sending || saveLead.isPending}
              placeholder={models.data?.default ? `Default (${models.data.default})` : "Default model"}
              onChange={(model) => void saveModel(model)}
              className="h-7 min-h-7 max-w-48 cursor-pointer appearance-none truncate border-0 bg-transparent pl-0 pr-4 text-[13px] outline-none" />
            <ChevronDown aria-hidden="true" className="pointer-events-none absolute right-1.5 size-3 text-muted-foreground" />
          </label>}
          {thinkingLevels.length > 0 && <Menu align="start" trigger={({ toggle, open }) => (
            <button type="button" onClick={toggle} aria-haspopup="menu" aria-expanded={open} disabled={sending} className={CHIP} title="Thinking level">
              Thinking: {selectedThinking || "Default"}
              <ChevronDown className="size-3 shrink-0 text-muted-foreground" />
            </button>
          )}>
            {(close) => thinkingLevels.map((level) => <MenuItem key={level} onClick={() => {
              setThinkingOverride({ projectId, model: selectedModel, value: level });
              close();
            }} hint={selectedThinking === level ? "Selected" : undefined}>{level}</MenuItem>)}
          </Menu>}
          <span className="flex-1" />
          <button type="submit" aria-label="Send" disabled={!project || !draft.trim() || sending}
            className="flex size-7 items-center justify-center rounded-md bg-primary text-primary-foreground hover:opacity-90 disabled:bg-field-hover disabled:text-faint disabled:opacity-100">
            <ArrowUp className="size-4" />
          </button>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-x-3.5 gap-y-1 px-1.5 pt-2 text-xs text-muted-foreground">
        {summary && <span>{summary.baseBranch && <>Base branch <span className="font-mono text-foreground/80">{summary.baseBranch === "mixed" ? "differs per repo" : summary.baseBranch}</span> · </>}{repoCountText(summary.count)}</span>}
        <span className="flex-1" />
        <span className="inline-flex items-center gap-1.5"><KeyCap>/</KeyCap> commands</span>
        <span className="inline-flex items-center gap-1.5"><KeyCap>Enter</KeyCap> sends</span>
        <span className="inline-flex items-center gap-1.5"><KeyCap>Shift</KeyCap><KeyCap>Enter</KeyCap> new line</span>
      </div>
      {slash && <SlashPopover state={slash} active={active} onHover={setHighlight} onPick={(index) => pick(slash, index)} />}
    </form>
  );
}

function ProjectMark({ project }: { project: Pick<Project, "name" | "kind"> | null }) {
  const label = project ? projectLabel(project) : "?";
  return <span aria-hidden="true" className="flex size-4 shrink-0 items-center justify-center rounded-[4px] border border-border bg-muted text-[9px] font-medium text-muted-foreground">{label.charAt(0).toUpperCase()}</span>;
}

function SlashPopover({ state, active, onHover, onPick }: { state: SlashState; active: number; onHover: (index: number) => void; onPick: (index: number) => void }) {
  const rows: { key: string; name: string; text: string }[] = state.kind === "commands"
    ? state.items.map((command) => ({ key: command.name, name: command.name, text: command.text }))
    : state.kind === "projects"
      ? state.items.map((project) => ({ key: project.id, name: projectLabel(project), text: "" }))
      : state.kind === "models"
        ? state.items.map((model) => ({ key: model.id, name: model.label, text: model.provider }))
        : [{ key: "rename", name: "/rename", text: state.title ? `Name the thread “${state.title}”` : "Type the name, then Enter" }];
  return (
    <div id="start-commands" role="listbox" aria-label={state.kind === "projects" ? "Projects" : state.kind === "models" ? "Models" : "Commands"}
      className="absolute top-full left-0 z-20 -mt-5 max-h-72 w-[min(22rem,100%)] overflow-y-auto rounded-lg border border-border bg-card p-1.5 shadow-lg">
      {rows.length === 0 && <p className="px-2.5 py-1.5 text-[13px] text-muted-foreground">No match.</p>}
      {rows.map((row, index) => (
        <div key={row.key} id={`start-command-${index}`} role="option" aria-selected={index === active}
          onPointerEnter={() => onHover(index)} onPointerDown={(event) => { event.preventDefault(); onPick(index); }}
          className={`flex cursor-pointer gap-2.5 rounded-md px-2.5 py-1.5 text-[13px] ${index === active ? "bg-accent" : ""}`}>
          <span className={state.kind === "commands" || state.kind === "rename" ? "w-20 shrink-0 font-mono" : "min-w-0 truncate"}>{row.name}</span>
          {row.text && <span className="min-w-0 truncate text-muted-foreground">{row.text}</span>}
        </div>
      ))}
    </div>
  );
}
