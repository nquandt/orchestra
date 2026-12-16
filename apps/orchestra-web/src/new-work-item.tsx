// The New work item dialog (C, and Ctrl+K "New work item"): the v4.4 project crumb, brief and borderless properties.
import { useQuery } from "@tanstack/react-query";
import { ChevronDown, Flag, Maximize2, Minimize2, X } from "lucide-react";
import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { KeyCap, Status } from "@orchestra/ui-session";
import { allows, type Project } from "@orchestra/orchestra-contract";
import { Button } from "@orchestra/ui-session/components/ui/button.tsx";
import { describe, type OrchestraApi } from "./api.ts";
import { Problem } from "./pending.tsx";
import { WORK_STATE_LABELS } from "./project-tabs.tsx";
import { membersQuery, workLabelsQuery } from "./queries.ts";
import { AgentAssigneeField, SponsorPicker, WorkLabelPicker } from "./work-metadata.tsx";
import { useNewWorkItem } from "./queries.ts";
import { trackingModeOf } from "./work-view-model.ts";
import { newItemRequest, newItemStatusOptions, PRIORITY_CHOICES } from "./work-item-model.ts";

/** The projects that can take a new work item: active, the person may write, and not Threads only. */
export function newItemProjects(projects: readonly Project[]): Project[] {
  return projects.filter((project) => project.state === "active" && allows(project.role, "write") && trackingModeOf(project) !== "threads");
}


export function NewWorkItemDialog({ api, projects, projectId, status, onClose }: {
  api: OrchestraApi;
  /** The projects the person may make an item in (`newItemProjects`). */
  projects: readonly Project[];
  /** The project of the current page (the default). */
  projectId: string;
  /** The status to start with (a column's +), else Proposed. */
  status?: "proposed" | "ready" | null;
  onClose: () => void;
}) {
  const [chosenProjectId, setChosenProjectId] = useState(() => projects.some((project) => project.id === projectId) ? projectId : projects[0]?.id ?? "");
  const project = projects.find((candidate) => candidate.id === chosenProjectId) ?? null;
  const mode = project ? trackingModeOf(project) : "workflow";
  const statusOptions = newItemStatusOptions(mode);
  const [title, setTitle] = useState("");
  const [brief, setBrief] = useState("");
  const [itemStatus, setItemStatus] = useState<"proposed" | "ready">(status ?? "proposed");
  const [priority, setPriority] = useState(0);
  const [createMore, setCreateMore] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [created, setCreated] = useState<string | null>(null);
  const titleRef = useRef<HTMLInputElement>(null);
  const create = useNewWorkItem(api);
  const labelResult = useQuery({ ...workLabelsQuery(api, chosenProjectId), enabled: Boolean(chosenProjectId) });
  const membersResult = useQuery({ ...membersQuery(api, chosenProjectId), enabled: Boolean(chosenProjectId) });
  const metadataAvailable = labelResult.data !== null && labelResult.data !== undefined;
  const labels = labelResult.data ?? [];
  const members = membersResult.data ?? [];
  const [selectedLabelIds, setSelectedLabelIds] = useState<string[]>([]);
  const [sponsorUserId, setSponsorUserId] = useState<string | null>(null);
  const [agentAssignee, setAgentAssignee] = useState("");
  const busy = create.isPending;

  useEffect(() => {
    setSelectedLabelIds([]);
    setSponsorUserId(null);
    setAgentAssignee("");
  }, [chosenProjectId]);

  useEffect(() => {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const frame = requestAnimationFrame(() => titleRef.current?.focus());
    return () => { cancelAnimationFrame(frame); previous?.focus(); };
  }, []);

  const submit = async () => {
    if (!project || busy) return;
    const input = newItemRequest({ title, brief, status: itemStatus, priority }, mode, false);
    if (!input) return;
    try {
      const item = await create.mutateAsync({ projectId: project.id, input: {
        ...input,
        ...(metadataAvailable ? {
          labelIds: selectedLabelIds,
          sponsorUserId,
          agentAssignee: agentAssignee.trim() || null,
        } : {}),
      }, startRun: false });
      setProblem(null);
      if (!createMore) {
        onClose();
        return;
      }
      setCreated(item.title);
      setTitle("");
      setBrief("");
      setSelectedLabelIds([]);
      setSponsorUserId(null);
      setAgentAssignee("");
      titleRef.current?.focus();
    } catch (error) {
      setProblem(describe(error));
    }
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === "Escape") {
      event.preventDefault();
      onClose();
    } else if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      void submit();
    }
  };
  const canSubmit = Boolean(project) && title.trim().length > 0 && !busy;

  return (
    <div className="fixed inset-0 z-[70] flex items-start justify-center bg-black/25 px-3 pt-28 dark:bg-black/60 md:pl-72" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <section role="dialog" aria-modal="true" aria-label="New work item" onKeyDown={onKeyDown}
        className={`field-focus flex max-h-[calc(100dvh-3rem)] w-full ${expanded ? "max-w-5xl" : "max-w-[680px]"} flex-col overflow-y-auto rounded-lg border border-input bg-popover shadow-2xl`}>
        <header className="flex h-12 shrink-0 items-center gap-1 px-3.5 text-[13px] text-muted-foreground">
          {project
            ? <label className="relative inline-flex h-7 max-w-56 items-center rounded-md hover:bg-field-hover">
              <span aria-hidden="true" className="pointer-events-none absolute left-1.5 flex size-4 items-center justify-center rounded border border-border bg-muted text-[9px] font-medium text-muted-foreground">{project.kind === "workspace" ? "W" : project.name.slice(0, 1).toUpperCase()}</span>
              <select aria-label="Project" value={chosenProjectId} disabled={projects.length < 2} onChange={(event) => setChosenProjectId(event.target.value)}
                className="h-7 max-w-56 appearance-none truncate rounded-md bg-transparent py-0.5 pl-6 pr-5 text-foreground">
                {projects.map((candidate) => <option key={candidate.id} value={candidate.id}>{candidate.kind === "workspace" ? "Workspace" : candidate.name}</option>)}
              </select>
              <ChevronDown aria-hidden="true" className="pointer-events-none absolute right-1 size-3 text-faint" />
            </label>
            : <span className="text-foreground">No project</span>}
          <span aria-hidden="true" className="text-faint">/</span>
          <span className="text-foreground">New work item</span>
          <span className="flex-1" />
          <Button type="button" variant="ghost" size="icon" aria-label={expanded ? "Restore dialog size" : "Expand dialog"} onClick={() => setExpanded((value) => !value)}>
            {expanded ? <Minimize2 /> : <Maximize2 />}
          </Button>
          <Button type="button" variant="ghost" size="icon" aria-label="Close" onClick={onClose}><X /></Button>
        </header>
        {!project
          ? <p className="px-5 py-6 text-sm text-muted-foreground">You have no project that takes work items. A project that tracks work in threads only has none; an owner can change that in the project settings.</p>
          : <>
            <div className="flex flex-col px-5 pt-1">
              <input ref={titleRef} aria-label="Title" placeholder="Title" maxLength={200} value={title} onChange={(event) => setTitle(event.target.value)}
                onKeyDown={(event) => { if (event.key === "Enter" && !event.metaKey && !event.ctrlKey) { event.preventDefault(); void submit(); } }}
                className="w-full bg-transparent text-[18px] leading-6 font-medium placeholder:text-muted-foreground" />
              <textarea aria-label="Brief" rows={6} maxLength={16 * 1024} placeholder="Write a brief. Markdown works."
                value={brief} onChange={(event) => setBrief(event.target.value)}
                className="mt-2 w-full resize-none bg-transparent text-[13px] leading-5 placeholder:text-muted-foreground" />
            </div>
            <div className="flex flex-wrap items-center gap-1 px-3.5 pt-1 pb-3">
              {statusOptions.length > 0 && <label className="inline-flex h-7 items-center gap-1 rounded-md px-1 hover:bg-field-hover">
                <Status state={itemStatus === "ready" ? "ready" : "proposed"} label={WORK_STATE_LABELS[itemStatus]} glyphOnly />
                <select aria-label="Status" className="h-7 appearance-none bg-transparent text-[13px] text-foreground" value={itemStatus} onChange={(event) => setItemStatus(event.target.value as "proposed" | "ready")}>
                  {statusOptions.map((option) => <option key={option} value={option}>{WORK_STATE_LABELS[option]}</option>)}
                </select>
                <ChevronDown aria-hidden="true" className="size-3 text-faint" />
              </label>}
              <label className="inline-flex h-7 items-center gap-1 rounded-md px-1 hover:bg-field-hover">
                <Flag aria-hidden="true" className="size-3.5 text-muted-foreground" />
                <select aria-label="Priority" className="h-7 appearance-none bg-transparent text-[13px] text-foreground" value={priority} onChange={(event) => setPriority(Number(event.target.value))}>
                  {PRIORITY_CHOICES.map((choice) => <option key={choice.value} value={choice.value}>{choice.label}</option>)}
                </select>
                <ChevronDown aria-hidden="true" className="size-3 text-faint" />
              </label>
              {metadataAvailable && <>
                <SponsorPicker members={members} selectedUserId={sponsorUserId} onChange={setSponsorUserId} />
                <AgentAssigneeField value={agentAssignee} onChange={setAgentAssignee} compact />
                <WorkLabelPicker labels={labels} selectedIds={selectedLabelIds} onChange={setSelectedLabelIds} />
              </>}
            </div>
            <Problem message={problem} />
            {created && !problem && <p role="status" className="px-5 pb-2 text-xs text-muted-foreground">Created “{created}”.</p>}
          </>}
        <footer className="flex min-h-[52px] shrink-0 flex-wrap items-center gap-2 border-t border-border px-3.5 py-2">
          <span className="flex-1" />
          <button type="button" role="switch" aria-checked={createMore} onClick={() => setCreateMore((value) => !value)}
            className="flex items-center gap-2 rounded-md text-[13px] text-muted-foreground hover:text-foreground">
            <span aria-hidden="true" className={`relative inline-block h-4 w-7 rounded-full transition-colors ${createMore ? "bg-info" : "bg-input"}`}>
              <span className={`absolute top-0.5 size-3 rounded-full bg-background transition-all ${createMore ? "left-3.5" : "left-0.5"}`} />
            </span>
            Create more
          </button>
          <Button variant="ghost" onClick={onClose}>Cancel <KeyCap>Esc</KeyCap></Button>
          <Button variant="default" disabled={!canSubmit} title="Create (Ctrl+Enter)" onClick={() => void submit()}>
            Create work item <KeyCap onPrimary>Ctrl</KeyCap><KeyCap onPrimary>Enter</KeyCap>
          </Button>
        </footer>
      </section>
    </div>
  );
}
