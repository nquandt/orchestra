import type { ReactNode } from "react";
import type { Member, WorkState, WorkSubmission } from "@orchestra/orchestra-contract";
import type { Item } from "@orchestra/client-core/types.ts";
import type { OrchestraApi } from "./api.ts";
import type { Project } from "@orchestra/orchestra-contract";

/** The pages of a project, in sidebar order. `threads` was `chats` before 5.14.0 (`#/projects/{id}/chats` still opens it). */
export type ProjectTabId = "overview" | "threads" | "work" | "settings";

/** The tab of a project link with no tab (`#/projects/{id}`): the Overview canvas. */
export const DEFAULT_PROJECT_TAB: ProjectTabId = "overview";

export interface ProjectTabContext {
  api: OrchestraApi;
  project: Project;
  content: Record<ProjectTabId, ReactNode>;
}

export interface ProjectTabDefinition {
  id: ProjectTabId;
  label: string;
  render: (context: ProjectTabContext) => ReactNode;
}

export const PROJECT_TABS: readonly ProjectTabDefinition[] = [
  { id: "overview", label: "Overview", render: ({ content }) => content.overview },
  { id: "threads", label: "Threads", render: ({ content }) => content.threads },
  { id: "work", label: "Work", render: ({ content }) => content.work },
  { id: "settings", label: "Settings", render: ({ content }) => content.settings },
];

/** Automations stays visible as the v4.4 fifth tab, marked proposal until the feature is approved. */
export const AUTOMATIONS_PROPOSAL_TAB = { label: "Automations" } as const;

/**
 * The pages of one project: a project that tracks work in threads only has no Work page in the sidebar or the tabs
 * (its `#/projects/{id}/work` route still opens, with a short note). An older server sends no mode: workflow.
 */
export function projectTabsFor(project: Pick<Project, "trackingMode"> | { trackingMode?: string | null }): readonly ProjectTabDefinition[] {
  return project.trackingMode === "threads" ? PROJECT_TABS.filter((tab) => tab.id !== "work") : PROJECT_TABS;
}

export const WORK_STATE_LABELS: Record<WorkState, string> = {
  proposed: "Proposed",
  ready: "Ready",
  in_work: "In progress",
  in_review: "In review",
  done: "Done",
  cancelled: "Cancelled",
};

/**
 * The cause of a work item move, in words. The API keeps its keys; an unknown cause shows with spaces.
 * `lead_promoted`: in 5.5.0 and earlier, each promote had this cause, also a promote by a person. Thus the words fit both.
 */
const WORK_CAUSE_TEXT: Record<string, string> = {
  created: "created",
  session_created: "created by a session",
  person_promoted: "promoted by a person",
  lead_promoted: "promoted for a lead or by a person",
  session_promoted: "promoted by a session",
  claimed: "claimed by a session",
  claim_released: "session released it",
  claim_lapsed: "claim expired",
  submitted: "session submitted it",
  person_reviewed_session: "moved to review by a person",
  completed: "marked done",
  return_limit: "parked at the return limit",
  review_failed: "returned after review",
  person_cancelled: "cancelled by a person",
};

export const workCauseText = (cause: string): string => WORK_CAUSE_TEXT[cause] ?? cause.replace(/_/g, " ");

/** Pull requests attached to a submitted work item; branch-wide searches are not card pull requests. */
export function workCardPullRequests(submission: WorkSubmission | null | undefined) {
  return submission?.pullRequests ?? [];
}

/** A missing sign-in name is the service account label; keep its opaque id out of visible text. */
export function projectMemberLabel(member: Pick<Member, "login" | "userId">) {
  return member.login ?? "Orchestra service";
}

/** Resolve a dispatch requester to a known member, otherwise identify it as a service. */
export function requesterLabel(requestedBy: string, members: readonly Member[]) {
  return members.find((member) => member.userId === requestedBy)?.login ?? "a service";
}

/**
 * The name of a person (a user ID) in words: "you" for the signed-in person, else the sign-in name of a known member,
 * else a short form of the ID (the first 8 characters). `full` is the ID, for a title attribute.
 */
export function personLabel(userId: string, members: readonly Pick<Member, "userId" | "login" | "you">[]): { text: string; full: string } {
  const member = members.find((candidate) => candidate.userId === userId);
  if (member?.you) return { text: "you", full: userId };
  if (member?.login) return { text: member.login, full: userId };
  return { text: userId.length > 8 ? `${userId.slice(0, 8)}…` : userId, full: userId };
}

type AgentMessage ={ id: string; text: string };

/** The newest agent-authored message, excluding reasoning and tool rows. */
export function latestAgentMessage(items: Iterable<Item>): AgentMessage | null {
  let latest: AgentMessage | null = null;
  for (const item of items) if (item.kind === "assistant_message") latest = { id: item.id, text: item.text };
  return latest;
}
