import type { ReactNode } from "react";
import type { WorkState } from "@orchestra/orchestra-contract";
import type { OrchestraApi } from "./api.ts";
import type { Project } from "@orchestra/orchestra-contract";

export type ProjectTabId = "overview" | "lead" | "work" | "sessions" | "leads" | "settings";

export interface ProjectTabContext {
  api: OrchestraApi;
  project: Project;
  content: Record<"overview" | "lead" | "work" | "sessions" | "leads" | "settings", ReactNode>;
}

export interface ProjectTabDefinition {
  id: ProjectTabId;
  label: string;
  render: (context: ProjectTabContext) => ReactNode;
}

export const PROJECT_TABS: readonly ProjectTabDefinition[] = [
  { id: "overview", label: "Overview", render: ({ content }) => content.overview },
  { id: "lead", label: "Lead", render: ({ content }) => content.lead },
  { id: "work", label: "Work", render: ({ content }) => content.work },
  { id: "sessions", label: "Sessions", render: ({ content }) => content.sessions },
  { id: "leads", label: "Leads", render: ({ content }) => content.leads },
  { id: "settings", label: "Settings", render: ({ content }) => content.settings },
];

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
