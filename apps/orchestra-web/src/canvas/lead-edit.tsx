/**
 * Edit a canvas with the project lead (docs/design/overview-canvases.md, part 5). The code view of a personal canvas
 * gets an aside "Ask the lead": a request starts or continues a quick thread with the lead, with the canvas as context.
 * The lead answers with a proposal (a whole document) that the service keeps for this person only. The person opens it:
 * the diff of name, needs, markup and script against the current draft, and the preview in the same sandboxed frame,
 * which runs only after "Run the preview" (the trust rule of code from another person). Accept makes it the draft (Save
 * then makes a version); Reject closes it.
 */
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Sparkles } from "lucide-react";
import type { Canvas, CanvasDocument, CanvasProposal, Me, Project } from "@orchestra/orchestra-contract";
import { Button } from "@orchestra/ui-session/components/ui/button.tsx";
import { Textarea } from "@orchestra/ui-session/components/ui/input.tsx";
import { cn } from "@orchestra/ui-session/lib/utils.ts";
import { describe, type OrchestraApi } from "../api.ts";
import { Problem } from "../pending.tsx";
import { keys } from "../query-keys.ts";
import { routeHash } from "../route.ts";
import { CanvasFrame, type CanvasDialogs } from "./canvas-frame.tsx";
import { diffHunks, openProposals, pollProposals, proposalChanges, type DiffRow } from "./proposal-model.ts";

/** What the code view gives to its aside and its review: the draft as it is now. */
export interface CodeViewState {
  draft: CanvasDocument;
  valid: boolean;
}

export const ASK_PLACEHOLDER = "Show my open PRs and a burn-down of last 4 weeks";

export function useCanvasProposals(api: OrchestraApi, project: Project, canvas: Canvas) {
  return useQuery({
    queryKey: keys.canvasProposals(project.id, canvas.id),
    queryFn: () => api.canvasProposals(project.id, canvas.id),
    // The lead answers in its thread; while the thread may still answer, look for a new proposal now and then.
    refetchInterval: (query) => (pollProposals(query.state.data) ? 5000 : false),
  });
}

/** The aside of the code view: the request box and the proposals of the lead. */
export function LeadAside({ api, project, canvas, view, openId, onOpen }: {
  api: OrchestraApi;
  project: Project;
  canvas: Canvas;
  view: CodeViewState;
  openId: string | null;
  onOpen: (proposal: CanvasProposal) => void;
}) {
  const client = useQueryClient();
  const proposals = useCanvasProposals(api, project, canvas);
  const [prompt, setPrompt] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [sent, setSent] = useState<string | null>(null);
  const viewer = project.role === "viewer";
  const unsupported = proposals.data === null;
  const thread = proposals.data?.thread ?? null;
  const open = openProposals(proposals.data);
  const decided = proposals.data?.items.filter((item) => item.state !== "open").slice(0, 3) ?? [];

  const ask = async () => {
    setBusy(true);
    setProblem(null);
    try {
      const result = await api.askCanvasLead(project.id, canvas.id, {
        prompt: prompt.trim(), clientId: crypto.randomUUID(), ...(view.valid ? { document: view.draft } : {}),
      });
      setPrompt("");
      setSent(result.thread.id);
      await client.invalidateQueries({ queryKey: keys.canvasProposals(project.id, canvas.id) });
    } catch (error) {
      setProblem(describe(error));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section aria-label="Ask the lead" className="flex flex-col gap-2 rounded-[10px] border border-border bg-card p-3 text-sm">
      <div className="flex items-center gap-1.5 font-medium"><Sparkles className="size-4" />Ask the lead</div>
      {unsupported ? (
        <p className="text-xs text-muted-foreground">This Orchestra service does not support editing a canvas with the lead yet.</p>
      ) : viewer ? (
        <p className="text-xs text-muted-foreground">Your project role is viewer: only owners and members work with a project lead.</p>
      ) : (
        <form className="flex flex-col gap-2" onSubmit={(event) => { event.preventDefault(); if (prompt.trim() !== "" && !busy) void ask(); }}>
          <Textarea rows={3} value={prompt} placeholder={ASK_PLACEHOLDER} aria-label="Request to the lead" onChange={(event) => setPrompt(event.target.value)}
            onKeyDown={(event) => { if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) { event.preventDefault(); event.currentTarget.form?.requestSubmit(); } }} />
          <p className="text-xs text-muted-foreground">
            {view.valid ? "The lead gets this request, your current draft, and the list of canvas queries and components."
              : "Your draft has problems: the lead gets the saved version."}
            {" "}It proposes a new version here; nothing is saved until you accept it and click Save.
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <Button type="submit" size="sm" variant="default" disabled={busy || prompt.trim() === ""}>{thread?.state === "open" ? "Send" : "Ask"}</Button>
            {(sent ?? thread?.id) && (
              <a className="text-xs text-muted-foreground underline" href={routeHash({ page: "thread", projectId: project.id, threadId: (sent ?? thread!.id) })}>Open the thread</a>
            )}
            {sent && <span className="text-xs text-muted-foreground">Sent. The proposal of the lead shows up here.</span>}
          </div>
        </form>
      )}
      <Problem message={problem ?? (proposals.error ? describe(proposals.error) : null)} />
      {open.length > 0 && (
        <ul className="flex flex-col gap-1" aria-label="Proposals of the lead">
          {open.map((proposal) => (
            <li key={proposal.id} className={cn("flex items-center gap-2 rounded-md border border-border p-2", openId === proposal.id && "bg-accent")}>
              <div className="min-w-0 flex-1">
                <div className="truncate font-medium">{proposal.document.name}</div>
                <div className="truncate text-xs text-muted-foreground">{proposal.note || "No note"} · on version {proposal.baseVersion} · {proposal.createdAt.slice(11, 16)}</div>
              </div>
              <Button size="sm" variant={openId === proposal.id ? "subtle" : "outline"} onClick={() => onOpen(proposal)}>{openId === proposal.id ? "Opened" : "Open"}</Button>
            </li>
          ))}
        </ul>
      )}
      {decided.length > 0 && (
        <ul className="flex flex-col gap-0.5 text-xs text-muted-foreground" aria-label="Decided proposals">
          {decided.map((proposal) => <li key={proposal.id} className="truncate">{proposal.document.name}: {proposal.state}{proposal.note ? ` · ${proposal.note}` : ""}</li>)}
        </ul>
      )}
    </section>
  );
}

function DiffBlock({ title, rows }: { title: string; rows: DiffRow[] }) {
  if (!rows.some((row) => row.kind !== "same")) return null;
  return (
    <details open className="rounded-md border border-border">
      <summary className="cursor-pointer px-2 py-1 text-xs text-muted-foreground">{title}</summary>
      <pre className="max-h-72 overflow-auto px-2 pb-2 font-mono text-[11px] leading-4">
        {diffHunks(rows).map((item, index) => item.kind === "skip"
          ? <div key={index} className="text-muted-foreground">… {item.count} unchanged {item.count === 1 ? "line" : "lines"}</div>
          : <div key={index} className={cn(item.kind === "add" && "bg-ok/15 text-ok", item.kind === "del" && "bg-danger/15 text-danger")}>{item.kind === "add" ? "+ " : item.kind === "del" ? "- " : "  "}{item.text}</div>)}
      </pre>
    </details>
  );
}

/**
 * An opened proposal in the right column of the code view: the changes against the draft, then the preview, which runs
 * only after "Run the preview". Accept or reject.
 */
export function ProposalReview({ api, project, me, canvas, dialogs, proposal, view, onAccepted, onClose }: {
  api: OrchestraApi;
  project: Project;
  me: Me | null;
  canvas: Canvas;
  dialogs: CanvasDialogs;
  proposal: CanvasProposal;
  view: CodeViewState;
  onAccepted: (proposal: CanvasProposal) => void;
  onClose: () => void;
}) {
  const client = useQueryClient();
  const [running, setRunning] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const changes = proposalChanges(view.draft, proposal.document);
  const decide = async (decision: "accepted" | "rejected") => {
    setBusy(true);
    setProblem(null);
    try {
      const decided = await api.decideCanvasProposal(project.id, canvas.id, proposal.id, decision);
      await client.invalidateQueries({ queryKey: keys.canvasProposals(project.id, canvas.id) });
      if (decision === "accepted") onAccepted(decided);
      else onClose();
    } catch (error) {
      setProblem(describe(error));
      setBusy(false);
    }
  };
  const nothing = !changes.name && !changes.description && changes.needsAdded.length === 0 && changes.needsRemoved.length === 0 && changes.added + changes.removed === 0;

  return (
    <section aria-label="Proposal of the lead" className="flex flex-col gap-2 rounded-[10px] border border-border bg-card p-3 text-sm">
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <div className="font-medium">Proposal of the lead: {proposal.document.name}</div>
          {proposal.note && <p className="text-xs text-muted-foreground">{proposal.note}</p>}
          {proposal.baseVersion !== canvas.version && (
            <p className="text-xs text-warn">The lead wrote it for version {proposal.baseVersion}; the canvas is at version {canvas.version}.</p>
          )}
        </div>
        <Button size="sm" variant="ghost" onClick={onClose} aria-label="Close the proposal">Close</Button>
      </div>
      <div className="text-xs text-muted-foreground">
        Against your draft: {nothing ? "no change" : `+${changes.added} −${changes.removed} lines`}
        {changes.name && <> · name “{changes.name.from}” → “{changes.name.to}”</>}
        {changes.description && <> · the description changes</>}
      </div>
      {(changes.needsAdded.length > 0 || changes.needsRemoved.length > 0) && (
        <ul className="flex flex-wrap gap-1.5 text-xs" aria-label="Changed needs">
          {changes.needsAdded.map((need) => <li key={need} className="rounded-full border border-ok/50 px-2 py-0.5 text-ok">+ {need}</li>)}
          {changes.needsRemoved.map((need) => <li key={need} className="rounded-full border border-danger/50 px-2 py-0.5 text-danger">− {need}</li>)}
        </ul>
      )}
      <DiffBlock title="Markup" rows={changes.markup} />
      <DiffBlock title="Script" rows={changes.script} />
      {running ? (
        <CanvasFrame key={proposal.id} api={api} project={project} me={me} document={proposal.document} stateKey={null} dialogs={dialogs} label="Proposal preview" />
      ) : (
        <div className="flex flex-col gap-2 rounded-md border border-dashed border-border p-3">
          <div className="font-medium">This proposal runs code from the project lead</div>
          <p className="text-xs text-muted-foreground">It runs in the same sandbox as any canvas, with no network and no access to your sign-in. It reads this data with your rights:</p>
          <ul className="flex flex-wrap gap-1.5">
            {proposal.document.needs.length === 0 ? <li className="text-xs text-muted-foreground">no data</li>
              : proposal.document.needs.map((need) => <li key={need} className="rounded-full border border-border px-2 py-0.5 text-xs">{need}</li>)}
          </ul>
          <div><Button size="sm" onClick={() => setRunning(true)}>Run the preview</Button></div>
        </div>
      )}
      <Problem message={problem} />
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="default" disabled={busy} onClick={() => void decide("accepted")}>Accept as my draft</Button>
        <Button size="sm" variant="ghost" disabled={busy} onClick={() => void decide("rejected")}>Reject</Button>
      </div>
    </section>
  );
}
