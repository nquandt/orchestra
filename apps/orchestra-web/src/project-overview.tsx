/**
 * The Overview page of a project (`#/projects/{id}/overview`): a canvas that each person builds
 * (docs/design/overview-canvases.md). The page shows the first of: the person's default canvas, the template that the
 * person picked, the project default, the built-in canvas. A tab row switches between the built-in canvas, the
 * template in use and up to three personal canvases. Each canvas runs in a sandboxed frame (canvas/canvas-frame.tsx).
 */
import { useCallback, useMemo, useRef, useState, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronDown, Download, MessageCircle, Plus, Star, Upload } from "lucide-react";
import {
  allows,
  CANVAS_MAX_BYTES,
  CANVAS_QUERY_NAMES,
  validateCanvas,
  type Canvas,
  type CanvasDocument,
  type CanvasList,
  type CanvasProposal,
  type CanvasQueryName,
  type CanvasSummary,
  type Me,
  type Project,
} from "@orchestra/orchestra-contract";
import { Button } from "@orchestra/ui-session/components/ui/button.tsx";
import { Input, Textarea } from "@orchestra/ui-session/components/ui/input.tsx";
import { Menu, MenuItem } from "@orchestra/ui-session/components/ui/menu.tsx";
import { Sheet } from "@orchestra/ui-session/components/ui/sheet.tsx";
import { describe, type OrchestraApi } from "./api.ts";
import { BUILTIN_CANVAS, STARTER_CANVAS } from "./canvas/builtin.ts";
import { CanvasFrame, type CanvasDialogs } from "./canvas/canvas-frame.tsx";
import { LeadAside, ProposalReview, type CodeViewState } from "./canvas/lead-edit.tsx";
import { activeCanvasId, exportCanvas, parseCanvasFile } from "./canvas/overview-model.ts";
import { DelayedPending, Problem } from "./pending.tsx";
import { personLabel } from "./project-tabs.tsx";
import { keys } from "./query-keys.ts";
import { meQuery, membersQuery } from "./queries.ts";
import { go } from "./route.ts";
import { QuietProjectSkeleton, StableLabel } from "./layout.tsx";

const BUILTIN = "builtin";

export function ProjectOverview({ api, project }: { api: OrchestraApi; project: Project }) {
  const client = useQueryClient();
  const list = useQuery({ queryKey: keys.canvases(project.id), queryFn: () => api.canvases(project.id) });
  const me = useQuery(meQuery(api));
  const members = useQuery(membersQuery(api, project.id));
  const [selected, setSelected] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [editWithLead, setEditWithLead] = useState(false);
  const [picker, setPicker] = useState(false);
  const [ask, setAsk] = useState<{ prompt: string; done: (started: boolean) => void } | null>(null);
  const [newItem, setNewItem] = useState<{ title: string; description: string; done: (created: boolean) => void } | null>(null);
  const importInput = useRef<HTMLInputElement>(null);
  const isOwner = allows(project.role, "admin");
  const refresh = useCallback(() => client.invalidateQueries({ queryKey: keys.canvases(project.id) }), [client, project.id]);
  const act = useCallback(async (work: () => Promise<unknown>) => {
    setProblem(null);
    try {
      return await work();
    } catch (error) {
      setProblem(describe(error));
    }
  }, []);

  const data = list.data;
  const activeId = selected ?? (data ? activeCanvasId(data) : BUILTIN);
  const personal = data?.personal.find((canvas) => canvas.id === activeId) ?? null;
  const template = data?.templates.find((summary) => summary.id === activeId) ?? null;
  // A template's document is read on its own (the list has summaries only).
  const templateQuery = useQuery({
    queryKey: [...keys.canvases(project.id), "template", template?.id ?? "", template?.version ?? 0],
    queryFn: () => api.canvas(project.id, template!.id),
    enabled: template !== null,
  });
  const active: { canvas: Canvas | null; document: CanvasDocument; stateKey: string } =
    personal ? { canvas: personal, document: personal.document, stateKey: personal.id }
      : template && templateQuery.data ? { canvas: templateQuery.data, document: templateQuery.data.document, stateKey: template.id }
        : { canvas: null, document: BUILTIN_CANVAS, stateKey: BUILTIN };

  const dialogs = useMemo<CanvasDialogs>(() => ({
    askLead: (prompt) => new Promise((resolve) => setAsk({ prompt, done: (started) => resolve({ started }) })),
    createWorkItem: (fields) => new Promise((resolve) => setNewItem({ title: fields.title ?? "", description: fields.description ?? "", done: (created) => resolve({ created }) })),
  }), []);

  if (list.error && !data) return <Problem message={describe(list.error)} />;
  if (!data) return <QuietProjectSkeleton kind="overview" />;

  const nameOf = (userId: string) => personLabel(userId, members.data ?? []).text;
  const atLimit = data.personal.length >= data.limits.personal;
  const isDefault = personal !== null && data.choice.defaultCanvasId === personal.id;
  const templateInUse = data.templates.find((t) => t.id === (data.choice.templateId ?? data.projectDefaultTemplateId)) ?? null;
  const tabs: { id: string; label: string; hint?: string }[] = [
    { id: BUILTIN, label: "Built-in overview" },
    ...(templateInUse ? [{ id: templateInUse.id, label: templateInUse.name, hint: "template" }] : []),
    ...(template && template.id !== templateInUse?.id ? [{ id: template.id, label: template.name, hint: "template" }] : []),
    ...data.personal.map((canvas) => ({ id: canvas.id, label: canvas.name, hint: data.choice.defaultCanvasId === canvas.id ? "default" : undefined })),
  ];
  const activeLabel = tabs.find((tab) => tab.id === activeId)?.label ?? active.document.name;
  const defaultCanvas = (personal && isDefault) || (!personal && activeId === BUILTIN && data.choice.defaultCanvasId === null);
  const canvasScope = [defaultCanvas ? "Your default" : null, templateInUse ? "project template" : null].filter(Boolean).join(" · ");

  const create = (input: Parameters<OrchestraApi["createCanvas"]>[1]) => act(async () => {
    const made = await api.createCanvas(project.id, { clientId: crypto.randomUUID(), ...input });
    await refresh();
    setSelected(made.id);
    setEditing(false);
    setEditWithLead(false);
    return made;
  });

  const importFile = async (file: File) => {
    if (file.size > CANVAS_MAX_BYTES * 2) return setProblem(`The file is too large: a canvas has at most ${CANVAS_MAX_BYTES / 1024} KiB.`);
    const parsed = parseCanvasFile(await file.text());
    if (!parsed.ok) return setProblem(`The file is not a canvas: ${parsed.errors.join("; ")}`);
    await create({ document: parsed.document, source: "import" });
  };
  const editCanvas = async (withLead: boolean) => {
    if (personal) {
      setEditWithLead(withLead);
      setEditing(true);
      return;
    }
    const copied = await create(template
      ? { fromTemplateId: template.id }
      : { document: { ...active.document, name: `${active.document.name} (copy)`.slice(0, 80) }, source: "editor" });
    if (copied) {
      setEditWithLead(withLead);
      setEditing(true);
    }
  };

  return (
    <div className="flex flex-col">
      <div className="-mx-4 -mt-6 flex min-h-11 flex-wrap items-center gap-2 border-b border-border px-4 sm:-mx-6 sm:px-6">
        <Menu trigger={({ toggle }) => <Button size="sm" variant="ghost" className="min-h-7" onClick={toggle} aria-label="Choose overview canvas"><StableLabel text={activeLabel} /><ChevronDown aria-hidden="true" /></Button>}>
          {(close) => (
            <>
              {tabs.map((tab) => <MenuItem key={tab.id} onClick={() => { close(); setSelected(tab.id); setEditing(false); setEditWithLead(false); }}>
                {tab.label}{tab.hint && <span className="ml-2 text-xs text-muted-foreground">{tab.hint}</span>}
              </MenuItem>)}
              <MenuItem onClick={() => { close(); setPicker(true); }}>Use a template…</MenuItem>
              <MenuItem disabled={atLimit} onClick={() => { close(); void create({ document: STARTER_CANVAS }); }}><Plus />Blank canvas</MenuItem>
              <MenuItem disabled={atLimit} onClick={() => { close(); void create({ document: { ...active.document, name: `${active.document.name} (copy)`.slice(0, 80) } }); }}>Copy of this canvas</MenuItem>
              <MenuItem disabled={atLimit} onClick={() => { close(); importInput.current?.click(); }}><Upload />Import a .canvas.json…</MenuItem>
              <MenuItem onClick={() => { close(); exportCanvas(active.document); }}><Download />Export canvas</MenuItem>
              {personal && <MenuItem disabled={isDefault} onClick={() => { close(); void act(async () => { await api.setCanvasChoice(project.id, { defaultCanvasId: personal.id, templateId: data.choice.templateId }); await refresh(); }); }}><Star />Set as default</MenuItem>}
              {personal && isOwner && <MenuItem onClick={() => { close(); void act(async () => { await api.publishCanvas(project.id, personal.id); await refresh(); }); }}>Publish as a project template</MenuItem>}
              {template && isOwner && <MenuItem onClick={() => { close(); void act(async () => { await api.setProjectDefaultCanvas(project.id, data.projectDefaultTemplateId === template.id ? null : template.id); await refresh(); }); }}>
                {data.projectDefaultTemplateId === template.id ? "Stop being the project default" : "Make the project default"}
              </MenuItem>}
              {data.choice.defaultCanvasId && <MenuItem onClick={() => { close(); void act(async () => { await api.setCanvasChoice(project.id, { defaultCanvasId: null, templateId: data.choice.templateId }); await refresh(); }); }}>Clear my default</MenuItem>}
              {personal && <MenuItem danger onClick={() => { close(); void act(async () => { await api.deleteCanvas(project.id, personal.id); setSelected(null); setEditing(false); setEditWithLead(false); await refresh(); }); }}>Delete this canvas</MenuItem>}
              {template && isOwner && <MenuItem danger onClick={() => { close(); void act(async () => { await api.deleteCanvas(project.id, template.id); setSelected(null); setEditing(false); setEditWithLead(false); await refresh(); }); }}>Delete this template</MenuItem>}
            </>
          )}
        </Menu>
        {canvasScope && <span className="text-xs text-muted-foreground">{canvasScope}</span>}
        <div className="ml-auto flex items-center gap-1">
          <Button size="sm" variant="ghost" className="min-h-7" disabled={(!personal && atLimit) || project.state !== "active" || !allows(project.role, "write")} onClick={() => void editCanvas(true)}>
            <MessageCircle aria-hidden="true" />Edit with the lead
          </Button>
          <Button size="sm" variant="outline" className="min-h-7" disabled={!personal && atLimit} onClick={() => { if (editing) { setEditing(false); setEditWithLead(false); } else void editCanvas(false); }}>{editing ? "Done" : "Edit"}</Button>
        </div>
        <input ref={importInput} type="file" accept=".json,application/json" className="hidden" onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = "";
          if (file) void importFile(file);
        }} />
      </div>
      <Problem message={problem} />

      <div className="pt-8">
        {template && templateQuery.isPending ? <DelayedPending label="Loading the template…" />
          : active.canvas && !active.canvas.trusted ? (
            <TrustPrompt canvas={active.canvas} author={nameOf(active.canvas.authorId)}
              onRun={() => act(async () => { await api.trustCanvas(project.id, active.canvas!.id, active.canvas!.version); await refresh(); await templateQuery.refetch(); })} />
          ) : editing && personal ? (
            editWithLead
              ? <CanvasLeadEditor key={`${personal.id}:${personal.version}`} api={api} project={project} me={me.data ?? null} canvas={personal} dialogs={dialogs} onSaved={async () => { await refresh(); }} />
              : <CanvasCodeView key={`${personal.id}:${personal.version}`} api={api} project={project} me={me.data ?? null} canvas={personal} dialogs={dialogs} onSaved={async () => { await refresh(); }} />
          ) : (
            <CanvasFrame key={`${activeId}:${active.canvas?.version ?? 0}`} api={api} project={project} me={me.data ?? null} document={active.document}
              stateKey={active.stateKey} dialogs={dialogs} label={`${active.document.name} canvas`} />
          )}
      </div>

      <TemplatePicker open={picker} onClose={() => setPicker(false)} templates={data.templates} list={data} nameOf={nameOf} atLimit={atLimit}
        onUse={(id) => act(async () => { await api.setCanvasChoice(project.id, { defaultCanvasId: data.choice.defaultCanvasId, templateId: id }); await refresh(); setSelected(id ?? BUILTIN); setEditing(false); setEditWithLead(false); setPicker(false); })}
        onCopy={(id) => { setPicker(false); void create({ fromTemplateId: id }); }} />

      <Sheet open={ask !== null} onClose={() => { ask?.done(false); setAsk(null); }} title="Ask the lead">
        {ask && <AskLeadDialog prompt={ask.prompt} onCancel={() => { ask.done(false); setAsk(null); }} onStart={async (prompt) => {
          const thread = await api.createLeadThread(project.id, { clientThreadId: crypto.randomUUID(), prompt });
          ask.done(true);
          setAsk(null);
          go({ page: "thread", projectId: project.id, threadId: thread.id });
        }} />}
      </Sheet>
      <Sheet open={newItem !== null} onClose={() => { newItem?.done(false); setNewItem(null); }} title="New work item">
        {newItem && <NewWorkItemDialog title={newItem.title} description={newItem.description} onCancel={() => { newItem.done(false); setNewItem(null); }}
          onCreate={async (title, description) => {
            await api.createWorkItem(project.id, title, "proposed", description);
            await client.invalidateQueries({ queryKey: keys.workAll(project.id) });
            newItem.done(true);
            setNewItem(null);
          }} />}
      </Sheet>
    </div>
  );
}

/** A canvas whose code is from another person (or a file) shows its needs and its author before its first run. */
function TrustPrompt({ canvas, author, onRun }: { canvas: Canvas; author: string; onRun: () => void }) {
  const from = canvas.source === "import" ? "an imported file" : author;
  return (
    <div className="flex flex-col gap-3 rounded-[10px] border border-border bg-card p-4 text-sm">
      <div className="font-medium">This canvas runs code from {from}</div>
      <p className="text-muted-foreground">
        “{canvas.document.name}” runs in a sandbox with no network and no access to your sign-in. It reads this data with your rights:
      </p>
      <ul className="flex flex-wrap gap-1.5">
        {canvas.document.needs.length === 0 ? <li className="text-muted-foreground">no data</li>
          : canvas.document.needs.map((need) => <li key={need} className="rounded-full border border-border px-2 py-0.5 text-xs">{need}</li>)}
      </ul>
      <div><Button variant="default" onClick={onRun}>Run this canvas</Button></div>
    </div>
  );
}

function TemplatePicker({ open, onClose, templates, list, nameOf, atLimit, onUse, onCopy }: {
  open: boolean; onClose: () => void; templates: CanvasSummary[]; list: CanvasList; nameOf: (id: string) => string; atLimit: boolean;
  onUse: (id: string | null) => void; onCopy: (id: string) => void;
}) {
  return (
    <Sheet open={open} onClose={onClose} title="Use a template">
      {templates.length === 0 ? <p className="text-sm text-muted-foreground">This project has no templates yet. A project owner publishes one from a personal canvas.</p> : (
        <ul className="flex flex-col gap-2">
          {templates.map((template) => (
            <li key={template.id} className="flex items-center gap-2 rounded-md border border-border p-2 text-sm">
              <div className="min-w-0 flex-1">
                <div className="truncate font-medium">{template.name}{list.projectDefaultTemplateId === template.id && <span className="ml-1.5 text-xs text-muted-foreground">project default</span>}</div>
                <div className="text-xs text-muted-foreground">by {nameOf(template.authorId)} · version {template.version}</div>
              </div>
              <Button size="sm" variant={list.choice.templateId === template.id ? "subtle" : "outline"} onClick={() => onUse(template.id)}>{list.choice.templateId === template.id ? "In use" : "Use"}</Button>
              <Button size="sm" variant="ghost" disabled={atLimit} onClick={() => onCopy(template.id)}>Copy</Button>
            </li>
          ))}
        </ul>
      )}
      {list.choice.templateId && <Button className="mt-3" size="sm" variant="ghost" onClick={() => onUse(null)}>Stop using a template</Button>}
    </Sheet>
  );
}

function AskLeadDialog({ prompt, onCancel, onStart }: { prompt: string; onCancel: () => void; onStart: (prompt: string) => Promise<void> }) {
  const [text, setText] = useState(prompt);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <form className="flex flex-col gap-3" onSubmit={async (event) => {
      event.preventDefault();
      setBusy(true);
      try {
        await onStart(text.trim());
      } catch (failure) {
        setError(describe(failure));
        setBusy(false);
      }
    }}>
      <p className="text-xs text-muted-foreground">The canvas asks to start a thread with the lead of this project.</p>
      <Textarea rows={4} value={text} onChange={(event) => setText(event.target.value)} aria-label="Prompt" />
      <Problem message={error} />
      <div className="flex justify-end gap-2">
        <Button onClick={onCancel}>Cancel</Button>
        <Button type="submit" variant="default" disabled={busy || text.trim() === ""}>Start thread</Button>
      </div>
    </form>
  );
}

function NewWorkItemDialog({ title, description, onCancel, onCreate }: { title: string; description: string; onCancel: () => void; onCreate: (title: string, description: string) => Promise<void> }) {
  const [name, setName] = useState(title);
  const [text, setText] = useState(description);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <form className="flex flex-col gap-3" onSubmit={async (event) => {
      event.preventDefault();
      setBusy(true);
      try {
        await onCreate(name.trim(), text);
      } catch (failure) {
        setError(describe(failure));
        setBusy(false);
      }
    }}>
      <p className="text-xs text-muted-foreground">The canvas filled in this work item. It is created only when you click Create.</p>
      <Input value={name} onChange={(event) => setName(event.target.value)} aria-label="Title" placeholder="Title" />
      <Textarea rows={4} value={text} onChange={(event) => setText(event.target.value)} aria-label="Description" placeholder="Description" />
      <Problem message={error} />
      <div className="flex justify-end gap-2">
        <Button onClick={onCancel}>Cancel</Button>
        <Button type="submit" variant="default" disabled={busy || name.trim() === ""}>Create</Button>
      </div>
    </form>
  );
}

/**
 * The code view with the aside "Ask the lead" (canvas/lead-edit.tsx). An opened proposal takes the place of the preview;
 * an accepted one becomes the draft (`initialDraft`), and Save makes the version as for any edit.
 */
function CanvasLeadEditor({ api, project, me, canvas, dialogs, onSaved }: {
  api: OrchestraApi; project: Project; me: Me | null; canvas: Canvas; dialogs: CanvasDialogs; onSaved: () => Promise<void>;
}) {
  const [accepted, setAccepted] = useState<CanvasProposal | null>(null);
  const [opened, setOpened] = useState<CanvasProposal | null>(null);
  return (
    <CanvasCodeView key={accepted?.id ?? "saved"} api={api} project={project} me={me} canvas={canvas} dialogs={dialogs} onSaved={onSaved}
      initialDraft={accepted?.document}
      aside={(view) => <LeadAside api={api} project={project} canvas={canvas} view={view} openId={opened?.id ?? null} onOpen={setOpened} />}
      review={opened ? (view) => (
        <ProposalReview key={opened.id} api={api} project={project} me={me} canvas={canvas} dialogs={dialogs} proposal={opened} view={view}
          onAccepted={(proposal) => { setOpened(null); setAccepted(proposal); }} onClose={() => setOpened(null)} />
      ) : undefined} />
  );
}

/**
 * The code view of a personal canvas: the markup, the script, the needs; a preview of the draft; save; the versions.
 * `aside` goes under the editor and `review` (an opened proposal of the lead) in place of the preview; both get the
 * draft as it is now. `initialDraft`: the draft to start from (an accepted proposal).
 */
export function CanvasCodeView({ api, project, me, canvas, dialogs, onSaved, initialDraft, aside, review }: {
  api: OrchestraApi;
  project: Project;
  me: Me | null;
  canvas: Canvas;
  dialogs: CanvasDialogs;
  onSaved: () => Promise<void>;
  initialDraft?: CanvasDocument;
  aside?: ReactNode | ((view: CodeViewState) => ReactNode);
  review?: (view: CodeViewState) => ReactNode;
}) {
  const [draft, setDraft] = useState<CanvasDocument>(initialDraft ?? canvas.document);
  const [preview, setPreview] = useState<CanvasDocument>(initialDraft ?? canvas.document);
  const [frameErrors, setFrameErrors] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [showVersions, setShowVersions] = useState(false);
  const versions = useQuery({ queryKey: [...keys.canvases(project.id), "versions", canvas.id, canvas.version], queryFn: () => api.canvasVersions(project.id, canvas.id), enabled: showVersions });
  const check = validateCanvas(draft);
  const changed = JSON.stringify(draft) !== JSON.stringify(canvas.document);
  const set = (fields: Partial<CanvasDocument>) => setDraft((current) => ({ ...current, ...fields }));
  const toggleNeed = (need: CanvasQueryName) => set({ needs: draft.needs.includes(need) ? draft.needs.filter((n) => n !== need) : [...draft.needs, need] });
  const run = () => {
    setFrameErrors([]);
    if (check.ok) setPreview(check.document);
  };
  const onError = useCallback((message: string) => setFrameErrors((list) => (list.includes(message) ? list : [...list, message].slice(-20))), []);
  const view: CodeViewState = { draft, valid: check.ok };

  return (
    <div className="grid gap-3 lg:grid-cols-2">
      <div className="flex min-w-0 flex-col gap-2">
        <label className="flex flex-col gap-1 text-xs text-muted-foreground">Name
          <Input value={draft.name} onChange={(event) => set({ name: event.target.value })} />
        </label>
        <label className="flex flex-col gap-1 text-xs text-muted-foreground">Markup
          <Textarea rows={16} spellCheck={false} className="font-mono text-xs" value={draft.markup} onChange={(event) => set({ markup: event.target.value })} />
        </label>
        <label className="flex flex-col gap-1 text-xs text-muted-foreground">Script (optional)
          <Textarea rows={10} spellCheck={false} className="font-mono text-xs" value={draft.script ?? ""} placeholder="export default { state() { return {}; }, queries: {}, computed: {}, actions: {} };"
            onChange={(event) => set({ script: event.target.value === "" ? undefined : event.target.value })} />
        </label>
        <fieldset className="flex flex-wrap gap-x-3 gap-y-1 text-xs">
          <legend className="mb-1 text-muted-foreground">Needs (the data it reads)</legend>
          {CANVAS_QUERY_NAMES.map((need) => (
            <label key={need} className="flex items-center gap-1"><input type="checkbox" checked={draft.needs.includes(need)} onChange={() => toggleNeed(need)} />{need}</label>
          ))}
        </fieldset>
        {!check.ok && <ul className="rounded-md border border-danger/50 p-2 font-mono text-xs text-danger">{check.errors.map((error) => <li key={error}>{error}</li>)}</ul>}
        <Problem message={problem} />
        <div className="flex flex-wrap gap-2">
          <Button onClick={run} disabled={!check.ok}>Preview</Button>
          <Button variant="default" disabled={!check.ok || !changed || saving} onClick={async () => {
            if (!check.ok) return;
            setSaving(true);
            setProblem(null);
            try {
              await api.saveCanvas(project.id, canvas.id, check.document, canvas.version);
              await onSaved();
            } catch (error) {
              setProblem(describe(error));
              setSaving(false);
            }
          }}>Save version {canvas.version + 1}</Button>
          <Button variant="ghost" disabled={!changed} onClick={() => setDraft(canvas.document)}>Discard changes</Button>
          <Button variant="ghost" onClick={() => setShowVersions((on) => !on)}>Versions</Button>
        </div>
        {showVersions && (
          <ul className="flex flex-col gap-1 text-xs">
            {versions.isPending && <li className="text-muted-foreground">Loading…</li>}
            {versions.data?.items.map((version) => (
              <li key={version.version} className="flex items-center gap-2">
                <span className="w-10">v{version.version}</span>
                <span className="min-w-0 flex-1 truncate">{version.name} · {version.source} · {version.createdAt.slice(0, 16).replace("T", " ")}</span>
                <Button size="sm" variant="ghost" disabled={version.version === canvas.version} onClick={async () => {
                  const detail = await api.canvasVersion(project.id, canvas.id, version.version);
                  setDraft(detail.document);
                }}>Load</Button>
              </li>
            ))}
          </ul>
        )}
        {typeof aside === "function" ? aside(view) : aside}
      </div>
      <div className="flex min-w-0 flex-col gap-2">
        {review ? review(view) : (
          <>
            <div className="text-xs text-muted-foreground">Preview (nothing is saved until you click Save; state is not kept)</div>
            {frameErrors.length > 0 && <ul className="rounded-md border border-warn/50 p-2 font-mono text-xs text-warn">{frameErrors.map((error) => <li key={error}>{error}</li>)}</ul>}
            <CanvasFrame key={JSON.stringify(preview)} api={api} project={project} me={me} document={preview} stateKey={null} dialogs={dialogs} onError={onError} label="Canvas preview" />
          </>
        )}
      </div>
    </div>
  );
}
