// The model of the start page (`#/` and `#/new-thread[/{project}]`): its default project, its lists, the repo line
// under the composer and the slash commands. No React here: test/start-page-model.test.ts covers it.
import { allows, type LeadThread, type NeedsYouCard, type Project, type ProjectRepo } from "@orchestra/orchestra-contract";
import type { ModelChoice } from "@orchestra/client-core/types.ts";

type ProjectFacts = Pick<Project, "id" | "name" | "kind" | "state" | "role">;

/** The projects where the person can start a thread: active, with write access. */
export function writableProjects<T extends ProjectFacts>(projects: readonly T[]): T[] {
  return projects.filter((project) => project.state === "active" && allows(project.role, "write"));
}

/** The name of a project in the UI: the personal project is "Workspace". */
export function projectLabel(project: Pick<Project, "name" | "kind">): string {
  return project.kind === "workspace" ? "Workspace" : project.name;
}

/** The project of the person's newest own thread (by `createdAt`): the project they used last. */
export function lastUsedProjectId(threads: readonly Pick<LeadThread, "projectId" | "ownerUserId" | "createdAt">[], personId: string): string | undefined {
  let newest: { projectId: string; at: number } | undefined;
  for (const thread of threads) {
    if (thread.ownerUserId !== personId) continue;
    const at = Date.parse(thread.createdAt);
    if (!Number.isFinite(at)) continue;
    if (!newest || at > newest.at) newest = { projectId: thread.projectId, at };
  }
  return newest?.projectId;
}

/**
 * The project that the composer starts with: the project of the route (`#/new-thread/{project}`), else the project the
 * person used last, else the Workspace, else the only writable project. Each one only when the person may write to it.
 * Undefined: no such project.
 */
export function startProjectId(projects: readonly ProjectFacts[], routeProjectId?: string, lastUsed?: string): string | undefined {
  const writable = writableProjects(projects);
  for (const candidate of [routeProjectId, lastUsed]) {
    if (candidate && writable.some((project) => project.id === candidate)) return candidate;
  }
  return writable.find((project) => project.kind === "workspace")?.id ?? (writable.length === 1 ? writable[0]!.id : undefined);
}

/**
 * The project whose Overview opens first when the person's start page is Overview: the project they used last, else
 * the Workspace, else the first active project. Undefined: no active project (then the start page opens).
 */
export function overviewStartProjectId(projects: readonly Pick<Project, "id" | "kind" | "state">[], lastUsed?: string): string | undefined {
  const active = projects.filter((project) => project.state === "active");
  if (lastUsed && active.some((project) => project.id === lastUsed)) return lastUsed;
  return active.find((project) => project.kind === "workspace")?.id ?? active[0]?.id;
}

/** One thread where the lead (or one of its child sessions) waits for the person. */
export interface WaitingThread {
  threadId: string;
  projectId: string;
  title: string;
  /** The Sand request kind of the oldest open request. */
  requestKind: string;
  /** A child session asks, not the lead. */
  child: boolean;
  /** When the oldest request opened (ISO time). */
  since: string;
}

/**
 * "Waiting for you": the lead questions of Needs you, one row per thread (its oldest request), the longest wait first.
 * `hidden`: thread IDs to leave out (an archive that waits for Undo).
 */
export function waitingThreads(cards: readonly NeedsYouCard[], hidden: ReadonlySet<string> = new Set()): WaitingThread[] {
  const byThread = new Map<string, WaitingThread>();
  for (const card of cards) {
    if (card.kind !== "lead_question" || hidden.has(card.threadId)) continue;
    const current = byThread.get(card.threadId);
    if (current && timeOf(current.since) <= timeOf(card.since)) continue;
    byThread.set(card.threadId, {
      threadId: card.threadId, projectId: card.projectId, title: card.title, requestKind: card.requestKind,
      child: card.delegationId !== null, since: card.since,
    });
  }
  return [...byThread.values()].sort((a, b) => timeOf(a.since) - timeOf(b.since));
}

function timeOf(value: string): number {
  const at = Date.parse(value);
  return Number.isFinite(at) ? at : 0;
}

/** "Recent": the person's open threads that do not wait for them, the last active first, at most `limit`. */
export function recentThreads<T extends Pick<LeadThread, "id" | "state" | "lastActivityAt">>(threads: readonly T[], waitingIds: ReadonlySet<string>, limit = 5): T[] {
  return threads
    .filter((thread) => thread.state !== "archived" && !waitingIds.has(thread.id))
    .sort((a, b) => timeOf(b.lastActivityAt) - timeOf(a.lastActivityAt))
    .slice(0, limit);
}

/** The line under the composer: the base branch of the project's repos (null: none known; "mixed": not one) and their count. */
export function repoSummary(repos: readonly Pick<ProjectRepo, "baseBranch" | "defaultBranch">[]): { baseBranch: string | null | "mixed"; count: number } {
  const branches = new Set(repos.map((repo) => repo.baseBranch ?? repo.defaultBranch).filter((branch): branch is string => !!branch));
  return { baseBranch: branches.size === 0 ? null : branches.size === 1 ? [...branches][0]! : "mixed", count: repos.length };
}

export function repoCountText(count: number): string {
  return count === 0 ? "No repos" : count === 1 ? "1 repo" : `${count} repos`;
}

/** The start cards of a person with no threads yet: a click fills the composer with `prompt`. */
export function starterCards(projectName: string | undefined): { title: string; text: string; prompt: string }[] {
  return [
    { title: "Plan a feature", text: "The lead writes a brief and the work items.", prompt: "Plan this feature: " },
    { title: "Ask about the board", text: "What is open, what is blocked, what is next.", prompt: "What is blocked on the board, and why?" },
    {
      title: "Review open pull requests", text: "The lead reads each diff and gives a verdict.",
      prompt: projectName ? `Review the open pull requests in ${projectName}.` : "Review the open pull requests.",
    },
  ];
}

// ---------------------------------------------------------------- slash commands

export type StartCommandName = "/new" | "/project" | "/model" | "/rename";

export interface StartCommand { name: StartCommandName; text: string }

/**
 * The commands of the start page, each one that works here. /model only when the person can set the model of their
 * lead in the project. (The detail level is the switch in the thread header.)
 */
export const START_COMMANDS: readonly StartCommand[] = [
  { name: "/new", text: "Start over with an empty thread" },
  { name: "/project", text: "Pick the project" },
  { name: "/model", text: "Change the model of your lead" },
  { name: "/rename", text: "Name the thread" },
];

export interface SlashContext {
  projects: readonly Pick<Project, "id" | "name" | "kind">[];
  /** Null: the model cannot be set now (no lead settings, not the owner, or no models). */
  models: readonly ModelChoice[] | null;
}

export type SlashState =
  | { kind: "commands"; items: StartCommand[] }
  | { kind: "projects"; items: Pick<Project, "id" | "name" | "kind">[] }
  | { kind: "models"; items: ModelChoice[] }
  | { kind: "rename"; title: string };

/**
 * What the popover shows for a draft. A draft that starts with "/" on one line is a command: "/pr" lists the commands
 * that start so, "/project web" lists the projects whose name has "web", "/model opus" the models, and "/rename Ship it"
 * names the thread. Null: no popover (the draft is a message).
 */
export function slashState(draft: string, context: SlashContext): SlashState | null {
  const match = /^\/(\S*)(?:[ \t]([^\r\n]*))?$/.exec(draft);
  if (!match) return null;
  const name = `/${match[1]!.toLowerCase()}`;
  const argument = match[2];
  const available = START_COMMANDS.filter((command) => command.name !== "/model" || (context.models !== null && context.models.length > 0));
  if (argument === undefined) {
    const items = available.filter((command) => command.name.startsWith(name));
    return items.length > 0 ? { kind: "commands", items } : null;
  }
  const command = available.find((candidate) => candidate.name === name);
  if (!command) return null;
  const query = argument.trim().toLowerCase();
  switch (command.name) {
    case "/new": return { kind: "commands", items: [command] };
    case "/project": return { kind: "projects", items: context.projects.filter((project) => projectLabel(project).toLowerCase().includes(query)) };
    case "/model": return { kind: "models", items: (context.models ?? []).filter((model) => model.label.toLowerCase().includes(query) || model.id.toLowerCase().includes(query)) };
    case "/rename": return { kind: "rename", title: argument.trim().slice(0, 200) };
  }
}

/** The number of rows a popover state has (the arrow keys move in them); a rename has one row: its title. */
export function slashRowCount(state: SlashState): number {
  return state.kind === "rename" ? 1 : state.items.length;
}

/** The next highlighted row after an arrow key: it wraps at both ends. */
export function moveHighlight(current: number, count: number, direction: 1 | -1): number {
  if (count <= 0) return 0;
  return (((current + direction) % count) + count) % count;
}
