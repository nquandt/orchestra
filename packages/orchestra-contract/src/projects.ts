import { z } from "zod";

/**
 * Projects and their members.
 *
 * Ported from Orchestra V4 (branch v4): the record and its states from `src/Orchestra.Projects/Contracts/ProjectsTypes.cs`
 * and `docs/blocks/projects.md` (rules PRJ-1 to PRJ-15); the roles from `src/Orchestra.Identity/Contracts/WellKnown.cs`
 * (`ProjectRoles`, IDN-26) and `src/Orchestra.Control/Api/ProjectRights.cs` (`ProjectLevel`, `Rank`, `Allows`).
 */

/** The project roles (V4 `ProjectRoles`): owner (admin), member (writes), viewer (reads). */
export const ROLES = ["owner", "member", "viewer"] as const;
export const Role = z.enum(ROLES);
export type Role = z.infer<typeof Role>;

/** What a role may do (V4 `ProjectLevel`). read: viewer and up. write: member and up. admin: owner. */
export type Level = "read" | "write" | "admin";

/** The rank of a role (V4 `ProjectRights.Rank`): the widest role wins. No role is 0. */
export const roleRank = (role: Role | null | undefined): number =>
  role === "owner" ? 3 : role === "member" ? 2 : role === "viewer" ? 1 : 0;

/** V4 `ProjectRights.Allows`. */
export function allows(role: Role | null | undefined, level: Level): boolean {
  const rank = roleRank(role);
  return level === "read" ? rank >= 1 : level === "write" ? rank >= 2 : rank >= 3;
}

/** A personal workspace or a shared project. */
export const ProjectKind = z.enum(["project", "workspace"]);
export type ProjectKind = z.infer<typeof ProjectKind>;

/**
 * How a project tracks work. threads: no work items, the lead and the threads hold the work. simple: open or closed items,
 * no states and no board. workflow: the work states and the board. A new project starts as simple; a project made before
 * this setting is workflow. The work items keep their states when the mode changes.
 */
export const TRACKING_MODES = ["threads", "simple", "workflow"] as const;
export const TrackingMode = z.enum(TRACKING_MODES);
export type TrackingMode = z.infer<typeof TrackingMode>;

/** `PUT /v1/projects/{id}/settings/tracking-mode`: only an owner. */
export const SetTrackingModeBody = z.strictObject({ trackingMode: TrackingMode });
export type SetTrackingModeBody = z.infer<typeof SetTrackingModeBody>;

/** The project states (PRJ-5). The only move is active to archived. */
export const ProjectState = z.enum(["active", "archived"]);
export type ProjectState = z.infer<typeof ProjectState>;


/** The closed list of archive reasons (PRJ-7). V4 also reserves "account_closed" for a later account close. */
export const ArchiveReason = z.enum(["owner_request"]);
export type ArchiveReason = z.infer<typeof ArchiveReason>;

const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;

/** A project name (PRJ-10): 1 to 80 characters, no control character. The service also refuses a name that looks like a secret. */
export const ProjectName = z
  .string()
  .min(1, "the name is empty")
  .max(80, "the name has more than 80 characters")
  .refine((name) => !CONTROL.test(name), "the name has a control character")
  .refine((name) => name.trim().length > 0, "the name is empty");

/** An idempotency key from the client (PRJ-9): the same key gives the same project. */
export const ClientProjectId = z
  .string()
  .min(1)
  .max(128)
  .refine((id) => !CONTROL.test(id), "the client project id has a control character");

/** A person: an Entra object ID (or, with the dev sign-in, a test name). 1 to 128 characters, no control character. */
export const UserId = z
  .string()
  .min(1)
  .max(128)
  .refine((id) => !CONTROL.test(id) && !/[\s/]/.test(id), "the user id is not valid");

/**
 * The key of a shared project (docs/design/project-agents.md §4): a lowercase letter, then 1 to 39 lowercase letters,
 * digits or dashes. Unique in the deployment and never changed. A workspace has none.
 */
export const PROJECT_KEY_PATTERN = /^[a-z][a-z0-9-]{1,39}$/;
export const PROJECT_KEY_MAX = 40;
export const ProjectKey = z
  .string()
  .regex(PROJECT_KEY_PATTERN, "the key must start with a lowercase letter and have 2 to 40 lowercase letters, digits or dashes");
export type ProjectKey = z.infer<typeof ProjectKey>;

/**
 * The key that Orchestra proposes for a name: lowercase, each run of other characters a dash, no dash at either end,
 * `p-` before a leading digit, at most 40 characters. A name with no letter or digit gives `project`; a name of one
 * letter gets the `p-` prefix too, so the result always matches PROJECT_KEY_PATTERN.
 */
export function deriveProjectKey(name: string): string {
  const base = name
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  if (!base) return "project";
  const prefixed = /^[0-9]/.test(base) || base.length < 2 ? `p-${base}` : base;
  return prefixed.slice(0, PROJECT_KEY_MAX).replace(/-+$/, "");
}

/** The key with a number at its end (`-2`, `-3`, ...), cut so that the whole stays at most 40 characters. */
export function projectKeyWithSuffix(key: string, n: number): string {
  const suffix = `-${n}`;
  return key.slice(0, PROJECT_KEY_MAX - suffix.length).replace(/-+$/, "") + suffix;
}

export const CreateProjectBody = z.strictObject({
  name: ProjectName,
  clientProjectId: ClientProjectId.optional(),
  /** The key of the new project. When absent, the server derives it from the name (deriveProjectKey). */
  key: ProjectKey.optional(),
});
export type CreateProjectBody = z.infer<typeof CreateProjectBody>;

export const RenameProjectBody = z.strictObject({ name: ProjectName });
export type RenameProjectBody = z.infer<typeof RenameProjectBody>;

export const ArchiveProjectBody = z.strictObject({ reason: ArchiveReason.default("owner_request") });
export type ArchiveProjectBody = z.infer<typeof ArchiveProjectBody>;


/** A project as the caller sees it, with the caller's role. */
export const Project = z.object({
  id: z.string(),
  name: z.string(),
  /** The immutable key of a shared project (ProjectKey); null for a workspace. An older server sends none. */
  key: z.string().nullable().optional(),
  kind: ProjectKind,
  state: ProjectState,
  /** Grows by one with each change (V4 `Project.Version`). */
  version: z.number().int(),
  /** The account that made the project. It stays an owner (V4 ADR 0008, `ProjectRights.RoleOf`). */
  ownerId: z.string(),
  createdAt: z.string(),
  updatedAt: z.string(),
  archivedAt: z.string().nullable(),
  role: Role,
  /** How the project tracks work. An older server sends none: then it is workflow. */
  trackingMode: TrackingMode.default("workflow"),
});
export type Project = z.infer<typeof Project>;

export const ProjectList = z.object({ items: z.array(Project) });
export type ProjectList = z.infer<typeof ProjectList>;

export const ProjectListQuery = z.object({ state: z.enum(["active", "archived", "all"]).default("active") });

export const Member = z.object({
  userId: z.string(),
  role: Role,
  /** The sign-in name, when the person has signed in to Orchestra once. */
  login: z.string().nullable(),
  /** True for the caller (V4 `MemberRoutes`: `you`). */
  you: z.boolean(),
  /** True for the account that made the project: it cannot be demoted or removed. */
  creator: z.boolean(),
  addedAt: z.string(),
});
export type Member = z.infer<typeof Member>;

export const MemberList = z.object({ items: z.array(Member) });
export type MemberList = z.infer<typeof MemberList>;

/** Add a member or change a role. Only an owner. */
export const SetMemberBody = z.strictObject({ role: Role });
export type SetMemberBody = z.infer<typeof SetMemberBody>;

/** A repository binding on one project, in dispatch order. */
export const ProjectRepo = z.object({
  repo: z.string(),
  baseBranch: z.string().nullable(),
  defaultBranch: z.string().nullable(),
  verified: z.boolean(),
  position: z.number().int().nonnegative(),
  addedBy: z.string(),
  addedAt: z.string(),
});
export type ProjectRepo = z.infer<typeof ProjectRepo>;

export const ProjectRepoList = z.object({ items: z.array(ProjectRepo) });
export type ProjectRepoList = z.infer<typeof ProjectRepoList>;

/** A repository returned by owner-only Git-host discovery. */
export const AvailableProjectRepo = z.strictObject({
  key: z.string().min(1),
  private: z.boolean(),
  pushedAt: z.string().datetime({ offset: true }).nullable(),
  bound: z.boolean(),
});
export type AvailableProjectRepo = z.infer<typeof AvailableProjectRepo>;

export const AvailableProjectRepoList = z.strictObject({
  login: z.enum(["ok", "missing"]),
  host: z.string().nullable(),
  repositories: z.array(AvailableProjectRepo),
});
export type AvailableProjectRepoList = z.infer<typeof AvailableProjectRepoList>;

const RepoBaseBranch = z.string().max(255).refine(
  (branch) => branch.length === 0 || (!/[\u0000-\u001f\u007f-\u009f]/.test(branch) && branch.trim().length > 0),
  "the base branch must have at most 255 characters and no control character",
);

/** Add a canonical repository binding from a key or a git remote URL. */
export const AddProjectRepoBody = z.strictObject({
  repo: z.string().min(1).max(2000),
  baseBranch: RepoBaseBranch.optional(),
});
export type AddProjectRepoBody = z.infer<typeof AddProjectRepoBody>;

/** An agent from Agent Plane whose registry entry names the project (docs/design/project-agents.md §5). */
export const ProjectAgent = z.object({
  id: z.string(),
  displayName: z.string(),
  description: z.string(),
  team: z.string(),
  /** The persona of lead threads; null for an agent with no personas. */
  lead: z.string().nullable(),
  /** The persona of delegated children and dispatched work; null for an agent with no personas. */
  worker: z.string().nullable(),
  /** The first characters of the lead persona's instructions. */
  instructionsPreview: z.string().nullable(),
  /** The agent's MCP servers and their tool patterns. */
  mcp: z.array(z.object({ name: z.string(), tools: z.array(z.string()) })),
});
export type ProjectAgent = z.infer<typeof ProjectAgent>;

/** `GET /v1/projects/{id}/agent`. */
export const ProjectAgentState = z.object({
  /** The project key that the agent's registry entry must name; null for a workspace. */
  key: z.string().nullable(),
  /** False when Agent Plane is not set up or did not answer. */
  connected: z.boolean(),
  /** The agent that the owner chose; it stays when the registry no longer names the project (then `current` is null). */
  agentId: z.string().nullable(),
  current: ProjectAgent.nullable(),
  available: z.array(ProjectAgent),
});
export type ProjectAgentState = z.infer<typeof ProjectAgentState>;

/** `PUT /v1/projects/{id}/agent`. */
export const SetProjectAgentBody = z.strictObject({ agentId: z.string().min(1).max(64) });
export type SetProjectAgentBody = z.infer<typeof SetProjectAgentBody>;
