// The Overview page of a project (`#/projects/{id}/overview`). A placeholder: the overview is designed but not built yet.
import type { Project } from "@orchestra/orchestra-contract";
import { EmptyState } from "@orchestra/ui-session/components/app-state.tsx";
import type { OrchestraApi } from "./api.ts";

export function ProjectOverview({ project }: { api: OrchestraApi; project: Project }) {
  return <EmptyState className="text-left">The overview of {project.name} will show its open work, its threads and what changed lately.</EmptyState>;
}
