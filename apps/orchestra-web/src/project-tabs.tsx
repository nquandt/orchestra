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
