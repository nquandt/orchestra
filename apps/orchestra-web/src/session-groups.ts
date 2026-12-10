import type { SessionSummary } from "@orchestra/client-core/types.ts";
import { groupSessionsWithProjects } from "@orchestra/ui-session/lib/grouping.ts";

export interface OrchestraSessionBatch {
  projectId: string;
  sessions: SessionSummary[];
}

export interface OrchestraProjectLabel {
  id: string;
  name: string;
}

/** The label filter that returned a session is its Orchestra project key, independent of Sand's project metadata. */
export function tagProjectSession(session: SessionSummary, projectId: string, projectName: string): SessionSummary {
  return { ...session, project: { id: projectId, name: projectName, kind: "shared" } };
}

/** Empty active projects remain visible; sessions for deleted/unlisted projects fall back to their opaque label ID. */
export function groupOrchestraSessions(batches: readonly OrchestraSessionBatch[], projects: readonly OrchestraProjectLabel[]) {
  const names = new Map(projects.map(({ id, name }) => [id, name]));
  const sessions = batches.flatMap(({ projectId, sessions }) =>
    sessions.map((session) => tagProjectSession(session, projectId, names.get(projectId) ?? projectId)),
  );
  return groupSessionsWithProjects(sessions, projects);
}
