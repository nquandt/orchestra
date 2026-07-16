import { request } from "./api.ts";
import { error } from "./output.ts";

export interface OrchestraProject {
  id: string;
  name: string;
  repoUrl?: string;
  branch?: string;
  defaultModel?: string;
  defaultMode?: string;
  repoIds?: string[];
}

export type ResolveProjectRefDeps = {
  request?: typeof request;
};

/** Resolve a project reference by exact id or case-insensitive name. */
export async function resolveProjectRef(
  apiUrl: string,
  token: string,
  ref: string,
  deps: ResolveProjectRefDeps = {},
): Promise<OrchestraProject> {
  const doRequest = deps.request ?? request;
  const needle = ref.trim();
  if (!needle) error("Project reference is required.", 2);

  const projects = (await doRequest(apiUrl, "/api/projects", { token })) as OrchestraProject[];
  if (!Array.isArray(projects)) error("Unexpected response from /api/projects");

  const byId = projects.find((p) => p.id === needle);
  if (byId) return byId;

  const lower = needle.toLowerCase();
  const byName = projects.filter((p) => p.name?.toLowerCase() === lower);
  if (byName.length === 1) return byName[0];
  if (byName.length > 1) {
    error(`Ambiguous project name "${ref}". Use the project id:\n${byName.map((p) => `  ${p.id}  ${p.name}`).join("\n")}`);
  }

  error(`Project not found: ${ref}. Run 'orca project list' to see available projects.`);
}
