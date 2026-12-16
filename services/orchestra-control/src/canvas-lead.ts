/**
 * Edit a canvas with the project lead (docs/design/overview-canvases.md, part 5). The aside of the code view asks the
 * caller's lead about one personal canvas: the first request starts a quick thread (no work item) whose first prompt has
 * the canvas reference and the document as context (lead_thread_contexts); a later request goes to the same open thread,
 * with the document again only when it changed. The lead answers with the tool canvas_propose (mcp.ts), which keeps a
 * proposal (CanvasStore.propose); the lead cannot save, publish or change a canvas.
 */
import { createHash } from "node:crypto";
import { canvasFollowUp, canvasThreadContext, type CanvasLeadAskBody, type CanvasLeadAskResult, type CanvasProposalList } from "@orchestra/orchestra-contract";
import { checkDocument, type CanvasStore } from "./canvases.ts";
import type { Db } from "./db.ts";
import type { LeadStore } from "./lead.ts";
import { looksLikeSecret, OrchestraError, type Caller } from "./store.ts";

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

interface CanvasThreadRow {
  thread_id: string;
  document_hash: string;
  state: string;
  client_thread_id: string;
}

export class CanvasLead {
  constructor(private readonly db: Db, private readonly canvases: CanvasStore, private readonly leads: LeadStore) {}

  /** The newest canvas thread of the caller for the canvas that is not archived. */
  private thread(caller: Caller, projectId: string, canvasId: string): Promise<CanvasThreadRow | null> {
    return this.db.get<CanvasThreadRow>(
      `SELECT c.thread_id, c.document_hash, t.state, t.client_thread_id FROM lead_thread_contexts c
       JOIN lead_threads t ON t.id = c.thread_id JOIN leads l ON l.id = t.lead_id
       WHERE c.ref_kind = 'canvas' AND c.ref_id = ? AND t.project_id = ? AND l.owner_kind = 'person' AND l.owner_user_id = ?
       AND t.state <> 'archived' ORDER BY c.created_at DESC, t.created_at DESC LIMIT 1`,
      canvasId, projectId, caller.id,
    );
  }

  async ask(caller: Caller, projectId: string, canvasId: string, body: CanvasLeadAskBody): Promise<CanvasLeadAskResult> {
    if (looksLikeSecret(body.prompt)) throw new OrchestraError("secret_detected", "the request looks like a secret");
    const canvas = await this.canvases.personal(caller, projectId, canvasId);
    const document = body.document === undefined ? canvas.document : checkDocument(body.document);
    const text = JSON.stringify(document);
    const draft = text !== JSON.stringify(canvas.document);
    const hash = sha256(text);
    const clientThreadId = `canvas-${sha256(`${canvas.id}\n${body.clientId}`).slice(0, 40)}`;
    const current = await this.thread(caller, projectId, canvas.id);
    // A retry of the request that made the thread gets the same answer.
    if (current?.client_thread_id === clientThreadId) return { thread: await this.leads.getThread(caller, current.thread_id), created: true };
    if (current?.state === "starting") throw new OrchestraError("invalid_state", "the canvas thread is still starting; ask again in a moment");
    if (current?.state === "open") {
      const changed = current.document_hash !== hash;
      await this.leads.sendPrompt(caller, current.thread_id, body.clientId, canvasFollowUp(body.prompt, changed ? document : null, draft));
      if (changed) await this.db.run("UPDATE lead_thread_contexts SET document_hash = ? WHERE thread_id = ?", hash, current.thread_id);
      return { thread: await this.leads.getThread(caller, current.thread_id), created: false };
    }
    const thread = await this.leads.createThread(
      caller, projectId,
      { clientThreadId, title: `Canvas: ${document.name}`.slice(0, 200), prompt: body.prompt },
      { refKind: "canvas", refId: canvas.id, text: canvasThreadContext({ canvasId: canvas.id, version: canvas.version, document, draft }), documentHash: hash },
    );
    return { thread, created: true };
  }

  async proposals(caller: Caller, projectId: string, canvasId: string): Promise<CanvasProposalList> {
    const items = await this.canvases.proposals(caller, projectId, canvasId);
    const thread = await this.thread(caller, projectId, canvasId);
    return { items, thread: thread ? { id: thread.thread_id, state: thread.state } : null };
  }

  /** The tool canvas_propose: `threadId` is the thread of the lead session; its context names the canvas. */
  async propose(caller: Caller, projectId: string, threadId: string, input: { document: unknown; note: string }) {
    const context = await this.db.get<{ ref_id: string }>(
      "SELECT ref_id FROM lead_thread_contexts WHERE thread_id = ? AND ref_kind = 'canvas'", threadId,
    );
    if (!context) throw new OrchestraError("invalid_state", "this thread is not about a canvas; the person asks from the code view of a canvas");
    const proposal = await this.canvases.propose(caller, projectId, { canvasId: context.ref_id, threadId, document: input.document, note: input.note });
    // The tool result leaves the document out: the lead has it.
    return {
      proposalId: proposal.id, canvasId: proposal.canvasId, baseVersion: proposal.baseVersion, state: proposal.state,
      next: "The person sees the proposal in the code view of the canvas, previews it, and accepts or rejects it.",
    };
  }
}
