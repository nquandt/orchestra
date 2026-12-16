/**
 * The models of "edit a canvas with the lead" (docs/design/overview-canvases.md, part 5): the line diff of a proposal
 * against the draft of the code view, the change of its needs, and the older-server check. No React here.
 */
import type { CanvasDocument, CanvasProposal, CanvasProposalList } from "@orchestra/orchestra-contract";

export type DiffRow = { kind: "same" | "add" | "del"; text: string };
export type DiffItem = DiffRow | { kind: "skip"; count: number };

/** Above this many cells (lines before x lines after) the diff is not aligned: every old line goes, every new line comes. */
const MAX_CELLS = 1_000_000;

const lines = (text: string): string[] => (text === "" ? [] : text.replace(/\r\n/g, "\n").split("\n"));

/** The lines of `before` and `after`, each kept, removed or added (a longest common subsequence). */
export function lineDiff(before: string, after: string): DiffRow[] {
  const a = lines(before);
  const b = lines(after);
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) { endA--; endB--; }
  const head: DiffRow[] = a.slice(0, start).map((text) => ({ kind: "same", text }));
  const tail: DiffRow[] = a.slice(endA).map((text) => ({ kind: "same", text }));
  const x = a.slice(start, endA);
  const y = b.slice(start, endB);
  const middle: DiffRow[] = [];
  if (x.length * y.length > MAX_CELLS) {
    middle.push(...x.map((text) => ({ kind: "del" as const, text })), ...y.map((text) => ({ kind: "add" as const, text })));
  } else {
    // lcs[i][j]: the length of the longest common subsequence of x[i..] and y[j..].
    const width = y.length + 1;
    const lcs = new Uint32Array((x.length + 1) * width);
    for (let i = x.length - 1; i >= 0; i--) {
      for (let j = y.length - 1; j >= 0; j--) {
        lcs[i * width + j] = x[i] === y[j] ? lcs[(i + 1) * width + j + 1]! + 1 : Math.max(lcs[(i + 1) * width + j]!, lcs[i * width + j + 1]!);
      }
    }
    let i = 0;
    let j = 0;
    while (i < x.length && j < y.length) {
      if (x[i] === y[j]) { middle.push({ kind: "same", text: x[i]! }); i++; j++; }
      else if (lcs[(i + 1) * width + j]! >= lcs[i * width + j + 1]!) middle.push({ kind: "del", text: x[i++]! });
      else middle.push({ kind: "add", text: y[j++]! });
    }
    while (i < x.length) middle.push({ kind: "del", text: x[i++]! });
    while (j < y.length) middle.push({ kind: "add", text: y[j++]! });
  }
  return [...head, ...middle, ...tail];
}

/** The changed lines with `context` lines around them; a longer run of kept lines becomes one "skip" item. */
export function diffHunks(rows: DiffRow[], context = 2): DiffItem[] {
  const near = rows.map(() => false);
  rows.forEach((row, index) => {
    if (row.kind === "same") return;
    for (let k = Math.max(0, index - context); k <= Math.min(rows.length - 1, index + context); k++) near[k] = true;
  });
  const items: DiffItem[] = [];
  let skipped = 0;
  rows.forEach((row, index) => {
    if (near[index]) {
      if (skipped > 0) items.push({ kind: "skip", count: skipped });
      skipped = 0;
      items.push(row);
    } else skipped++;
  });
  if (skipped > 0) items.push({ kind: "skip", count: skipped });
  return items;
}

export interface ProposalChanges {
  name: { from: string; to: string } | null;
  description: boolean;
  needsAdded: string[];
  needsRemoved: string[];
  markup: DiffRow[];
  script: DiffRow[];
  /** The added and removed lines of markup and script. */
  added: number;
  removed: number;
}

/** What a proposal changes in the draft of the code view. */
export function proposalChanges(draft: CanvasDocument, proposal: CanvasDocument): ProposalChanges {
  const markup = lineDiff(draft.markup, proposal.markup);
  const script = lineDiff(draft.script ?? "", proposal.script ?? "");
  const count = (kind: "add" | "del") => [...markup, ...script].filter((row) => row.kind === kind).length;
  return {
    name: draft.name === proposal.name ? null : { from: draft.name, to: proposal.name },
    description: (draft.description ?? "") !== (proposal.description ?? ""),
    needsAdded: proposal.needs.filter((need) => !draft.needs.includes(need)),
    needsRemoved: draft.needs.filter((need) => !proposal.needs.includes(need)),
    markup,
    script,
    added: count("add"),
    removed: count("del"),
  };
}

/** The open proposals, newest first (the list is newest first). */
export const openProposals = (list: CanvasProposalList | null | undefined): CanvasProposal[] => list?.items.filter((item) => item.state === "open") ?? [];

/** Ask again while the lead may still answer: the canvas thread is starting or open. */
export const pollProposals = (list: CanvasProposalList | null | undefined): boolean =>
  list?.thread?.state === "open" || list?.thread?.state === "starting";

/** The 404 of a service that is older than a route (its router answers "no such route"), not of a missing canvas. */
export function isMissingRoute(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const failure = error as { status?: unknown; message?: unknown };
  return failure.status === 404 && failure.message === "no such route";
}
