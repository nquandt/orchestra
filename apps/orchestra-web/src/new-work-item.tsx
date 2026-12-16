// The New work item dialog (C, and Ctrl+K "New work item"): "<project> › New work item", a title, a brief, property
// chips, Create more, Create and, where agent runs are on, Create and start agent run.
import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { allows, type Project } from "@orchestra/orchestra-contract";
import { Button } from "@orchestra/ui-session/components/ui/button.tsx";
import { describe, type OrchestraApi } from "./api.ts";
import { Problem } from "./pending.tsx";
import { WORK_STATE_LABELS } from "./project-tabs.tsx";
import { useNewWorkItem } from "./queries.ts";
import { trackingModeOf } from "./work-view-model.ts";
import { newItemRequest, newItemStatusOptions, PRIORITY_CHOICES } from "./work-item-model.ts";

/** The projects that can take a new work item: active, the person may write, and not Threads only. */
export function newItemProjects(projects: readonly Project[]): Project[] {
  return projects.filter((project) => project.state === "active" && allows(project.role, "write") && trackingModeOf(project) !== "threads");
}

const CHIP = "h-7 rounded-md border border-border bg-muted/50 px-2 text-[13px] text-foreground hover:border-foreground/30 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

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
  const [problem, setProblem] = useState<string | null>(null);
  const [created, setCreated] = useState<string | null>(null);
  const titleRef = useRef<HTMLInputElement>(null);
  const create = useNewWorkItem(api);
  const busy = create.isPending;

  useEffect(() => {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const frame = requestAnimationFrame(() => titleRef.current?.focus());
    return () => { cancelAnimationFrame(frame); previous?.focus(); };
  }, []);

  const submit = async (startRun: boolean) => {
    if (!project || busy) return;
    const input = newItemRequest({ title, brief, status: itemStatus, priority }, mode, startRun);
    if (!input) return;
    try {
      const item = await create.mutateAsync({ projectId: project.id, input, startRun });
      setProblem(null);
      if (!createMore) {
        onClose();
        return;
      }
      // Create more: the dialog stays open and empty; the chips keep their values.
      setTitle("");
      setBrief("");
      setCreated(item.title);
      titleRef.current?.focus();
    } catch (error) {
      setProblem(describe(error));
    }
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      void submit(false);
    }
  };
  const canSubmit = Boolean(project) && title.trim().length > 0 && !busy;

  return (
    <div className="fixed inset-0 z-[70] flex items-start justify-center bg-black/40 px-3 pt-[12vh]" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <section role="dialog" aria-modal="true" aria-label="New work item" onKeyDown={onKeyDown}
        className="flex max-h-[calc(100dvh-3rem)] w-full max-w-[720px] flex-col overflow-y-auto rounded-xl border border-border bg-background shadow-2xl">
        <header className="flex items-center gap-2 px-4 pt-3 pb-1 text-[13px] text-muted-foreground">
          {projects.length > 1
            ? <select aria-label="Project" value={chosenProjectId} onChange={(event) => setChosenProjectId(event.target.value)}
              className="max-w-56 truncate rounded-md bg-transparent py-0.5 pr-1 text-foreground hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
              {projects.map((candidate) => <option key={candidate.id} value={candidate.id}>{candidate.kind === "workspace" ? "Workspace" : candidate.name}</option>)}
            </select>
            : <span className="text-foreground">{project ? (project.kind === "workspace" ? "Workspace" : project.name) : "No project"}</span>}
          <span aria-hidden="true">›</span>
          <span className="text-foreground">New work item</span>
        </header>
        {!project
          ? <p className="px-4 py-6 text-sm text-muted-foreground">You have no project that takes work items. A project that tracks work in threads only has none; an owner can change that in the project settings.</p>
          : <>
            <div className="flex flex-col gap-1.5 px-4 pt-1 pb-3">
              <input ref={titleRef} aria-label="Title" placeholder="Title" maxLength={200} value={title} onChange={(event) => setTitle(event.target.value)}
                onKeyDown={(event) => { if (event.key === "Enter" && !event.metaKey && !event.ctrlKey) { event.preventDefault(); void submit(false); } }}
                className="bg-transparent text-xl font-semibold outline-none placeholder:text-muted-foreground" />
              <textarea aria-label="Brief" rows={5} maxLength={16 * 1024} placeholder="Brief: what to change, and how to check it. List lines are the acceptance items."
                value={brief} onChange={(event) => setBrief(event.target.value)}
                className="resize-none bg-transparent text-sm outline-none placeholder:text-muted-foreground" />
            </div>
            <div className="flex flex-wrap gap-1.5 px-4 pb-3">
              {statusOptions.length > 0 && <select aria-label="Status" className={CHIP} value={itemStatus} onChange={(event) => setItemStatus(event.target.value as "proposed" | "ready")}>
                {statusOptions.map((option) => <option key={option} value={option}>{WORK_STATE_LABELS[option]}</option>)}
              </select>}
              <select aria-label="Priority" className={CHIP} value={priority} onChange={(event) => setPriority(Number(event.target.value))}>
                {PRIORITY_CHOICES.map((choice) => <option key={choice.value} value={choice.value}>{choice.label}</option>)}
              </select>
            </div>
            <Problem message={problem} />
            {created && !problem && <p role="status" className="px-4 pb-2 text-xs text-muted-foreground">Created “{created}”.</p>}
          </>}
        <footer className="flex flex-wrap items-center gap-2.5 border-t border-border px-4 py-2.5">
          <span className="flex-1" />
          <button type="button" role="switch" aria-checked={createMore} onClick={() => setCreateMore((value) => !value)}
            className="flex items-center gap-2 rounded-md text-[13px] text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
            <span aria-hidden="true" className={`relative inline-block h-4 w-7 rounded-full transition-colors ${createMore ? "bg-info" : "bg-muted-foreground/40"}`}>
              <span className={`absolute top-0.5 size-3 rounded-full bg-background transition-all ${createMore ? "left-3.5" : "left-0.5"}`} />
            </span>
            Create more
          </button>
          {api.dispatchEnabled && project && <Button variant="outline" disabled={!canSubmit} onClick={() => void submit(true)}>Create and start agent run</Button>}
          <Button variant="default" disabled={!canSubmit} title="Create (Ctrl+Enter)" onClick={() => void submit(false)}>Create</Button>
        </footer>
      </section>
    </div>
  );
}
