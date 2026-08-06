// Request/response DTOs for Orchestra.Api minimal API endpoints.
// Deliberately declared with NO namespace (global namespace) to preserve the
// OpenAPI schema names exactly as they were when these records were file-local
// types inside Program.cs (see ADR-13 / ADR-14).

record CreateJobRequest(string RepoUrl, string Prompt, string? Branch, string? Model, string? ProjectId, string? CredentialName, string? Title = null, string? RoleId = null, string? Description = null, string? SessionKind = null,
    /// <summary>Which agent runs this. Null/'orca' = the built-in harness. Unknown ids are stored and fail at the worker.</summary>
    string? Harness = null,
    /// <summary>Starting mode: agent | plan | ask. Null = agent. A closed set — an unknown value is a 400.</summary>
    string? AgentMode = null);
record ContinueJobRequest(string? Prompt = null, string? Model = null);
// RepoUrl is the CLI back-compat path; the web sends RepoIds (registry ids, ≤1 until
// multi-repo lands) or neither for a repo-less session (web-portal-agent.md Phase W3).
record CreateSessionRequest(string? RepoUrl = null, string? Branch = null, string? Prompt = null, string? Model = null, string? ProjectId = null, string? CredentialName = null, string? Title = null, string[]? RepoIds = null,
    /// <summary>Which agent runs this session. Null/'orca' = the built-in harness.</summary>
    string? Harness = null,
    /// <summary>Starting mode: agent | plan | ask. Null = agent.</summary>
    string? AgentMode = null);

/// <summary>Mid-session mode switch. Harness is deliberately absent — it is a process already running.</summary>
record SetSessionModeRequest(string Mode);

/// <summary>
/// Act on a published plan without a new session: switch to agent mode and run it as the
/// next turn. Entries are untyped — there is no PlanEntry DTO in this API layer, the same
/// as the `plan` tool's own payload; sanitized worker-side by normalizePlanEntries.
/// </summary>
record BuildFromPlanRequest(object[] Entries, bool Fresh = false, string? Origin = null);

/// <summary>One harness this deployment can run, for the create-page picker.</summary>
record HarnessResponse(string Id, string Name, string Description, bool IsDefault);
record SessionRepoDto(string Name, string Url, string Branch, string? PrUrl);
record SessionResponse(string Id, string RepoUrl, string Branch, string Status, string Model, string? PrUrl, DateTime CreatedAt, DateTime? CompletedAt, SessionRepoDto[]? Repos,
    /// <summary>private | project | team — who else in the tenant may read this transcript.</summary>
    string Visibility,
    /// <summary>What the caller may do here: read | steer | own. Lets a client hide a follow-up box
    /// it would only get a 403 from, rather than discovering the rule by being refused.</summary>
    string? Access = null,
    /// <summary>Which agent is running. Surfaced so a session on a non-default agent visibly says so —
    /// otherwise a transcript that behaves differently has no explanation on screen.</summary>
    string? Harness = null,
    /// <summary>The mode the session started in. Mid-session switches arrive as transcript events.</summary>
    string? AgentMode = null)
{
    public SessionResponse(Orchestra.Domain.Models.Job session, string? access = null)
        : this(session.Id, session.RepoUrl, session.Branch, session.Status, session.Model, session.PrUrl, session.CreatedAt, session.CompletedAt,
            session.GetRepos() is { Count: > 0 } repos
                ? repos.Select(r => new SessionRepoDto(r.Name, r.Url, r.Branch, r.PrUrl)).ToArray()
                : null,
            session.Visibility ?? Orchestra.Domain.Models.Visibilities.Team,
            access,
            session.Harness,
            session.AgentMode) { }
}

record UpdateSessionRequest(string Visibility);

// --- Phase 6: teams, grants, audit ---
record TeamDto(string Id, string Name, string Slug, DateTime CreatedAt);
record CreateTeamRequest(string Name, string? Slug = null);
/// <summary>
/// A team member, with enough identity to render them.
///
/// <para><c>DisplayName</c>, <c>Kind</c> and <c>Email</c> are here because a bare 12-character
/// <c>PrincipalId</c> is unusable in a UI: nothing else in the API resolves one to a person, so a
/// member list or a share picker could only show an opaque id, and adding a member would mean typing
/// one the caller cannot discover. <c>Email</c> is null for agents and for providers that return no
/// email claim.</para>
/// </summary>
record TeamMemberDto(string PrincipalId, string Role, DateTime CreatedAt, string DisplayName, string Kind, string? Email);
record AddTeamMemberRequest(string PrincipalId, string Role);
record ProjectGrantDto(string PrincipalId, string Role, string? GrantedByPrincipalId, DateTime CreatedAt);
record CreateProjectGrantRequest(string PrincipalId, string Role);
record AuditEventDto(
    string Id, DateTime OccurredAt, string ActorType, string? ActorId, string Action,
    string SubjectType, string? SubjectId, string? BeforeJson, string? AfterJson, string? Origin);

record SessionShareDto(string PrincipalId, string Role, string? GrantedByPrincipalId, DateTime CreatedAt);
record CreateSessionShareRequest(string PrincipalId, string Role);
record CreateProjectRequest(string Name, string? RepoUrl = null, string? Branch = null, string? DefaultModel = null, string? DefaultMode = null, string[]? RepoIds = null);
record UpdateProjectRequest(string? Name, string? DefaultModel, string? DefaultMode, string[]? RepoIds);
record ProjectDto(
    string Id, string Name, string RepoUrl, string Branch, string DefaultModel,
    string DefaultMode, DateTime CreatedAt, string[] RepoIds);
record CreateRepoRequest(string Name, string Url, string? DefaultBranch, string? CredentialName, string? Description);
record UpdateRepoRequest(string? Name, string? Url, string? DefaultBranch, string? CredentialName, string? Description);
record HitlResponse(System.Text.Json.JsonElement Payload);
record CreateTaskRequest(
    string Title, string? Description, string? ProjectId, string? ParentId,
    string? RoleId, string? Mode, string[]? DependencyIds, string? DependencyRule,
    int? Priority, string? CreatedBy,
    /// <summary>Client hint only (dashboard | cli | api) — carries no authority. Agent origin comes from the token.</summary>
    string? Origin = null);
record UpdateTaskRequest(string? Title, string? Status, string? Description, string? RoleId, string? Mode, string? AssignedJobId, int? Priority, string? ProjectId = null);
record NoteTaskRequest(string? Summary, string[]? Artifacts, bool Append = false, bool OnlyIfEmpty = false);
record CompleteTaskRequest(string Summary, string[]? Artifacts);
record FailTaskRequest(string Reason, string? Severity);
record RunTaskRequest(string? Model);
record CreateCredentialRequest(string Name, string Type, string Pat);
record SteerRequest(string Text, string? Origin = null);
record AddSessionRepoRequest(string RepoId);
record CreatePrRequest(string? Title, string? Description);
record PrCommentRequest(string Body);

// --- Session file explorer ---
/// <summary>
/// A read-only filesystem query against a session's live sandbox.
/// </summary>
/// <param name="Op">One of <see cref="FsOps.All"/> — list a directory, read a file, or diff.</param>
/// <param name="Path">Workspace-relative. Null or empty means the workspace root. Containment is
/// enforced in the sandbox, which is the only place that can resolve symlinks honestly.</param>
/// <param name="Depth">Recursion depth for <c>fs_list</c>; the worker clamps it.</param>
record FsRequest(string Op, string? Path = null, int? Depth = null);

/// <summary>
/// The ticket for an fs query. The answer is not here: it arrives as an <c>fs_result</c> event on
/// the session's SSE stream carrying this same <paramref name="RequestId"/>.
/// </summary>
record FsRequestResponse(string RequestId, string Op);

/// <summary>The fs verbs the worker implements, named once so the API and its errors cannot drift.</summary>
static class FsOps
{
    public const string List = "fs_list";
    public const string Read = "fs_read";
    public const string Diff = "fs_diff";

    public static readonly string[] All = [List, Read, Diff];

    public static bool IsKnown(string? op) => op is not null && Array.IndexOf(All, op) >= 0;
}

// --- OpenAPI response DTOs (ADR-14) ---
record TaskSourceJobDto(string Id, string Model, string Status, string PromptPreview);
record TaskAssignedJobDto(string Id, string Status, string? PrUrl, int? PrId, string? PrStatus, string? PrProvider);
record TaskDto(
    string Id, string? ProjectId, string? ParentId, string Title, string Description,
    string Status, int Priority, string? AssignedJobId, string? RoleId, string Mode,
    string? DependencyIds, string DependencyRule, string? ResultSummary, string? ResultArtifacts,
    string? SessionId, string? GitBranch, string CreatedBy, DateTime CreatedAt,
    DateTime? StartedAt, DateTime? CompletedAt, int? ChildrenCount,
    TaskSourceJobDto? SourceJob, TaskAssignedJobDto? AssignedJob,
    string? ActorType, string? ActorId, string? TriggeredByJobId, string? Origin);
record JobEventLogEntryDto(string Id, string JobId, string EventType, string Data, DateTime CreatedAt);
record ReconcileResponse(bool Reconciled, Orchestra.Domain.Models.Job Job, string? PrUrl);
record CreatePrResponse(string Url, int? PrId, string? Provider, bool Existing);
record PrCommentResponse(string PrUrl);
record MergePrRequest(string? CommitMessage);
record MergePrResponse(string PrUrl, string? MergeCommitSha);
record CreatedJobResponse(Orchestra.Domain.Models.Job Job, Orchestra.Domain.Models.AgentTask Task);
record DefaultBranchResponse(string Branch, string Source);
record ErrorResponse(string Error);

// --- Agent governance (phase 4) ---
/// <summary>A freshly minted or renewed job-bound agent token.</summary>
record JobTokenResponse(string Token, DateTime ExpiresAt, string[] Capabilities);

/// <summary>One declared agent identity submitted for reconciliation.</summary>
record AgentIdentityDeclarationDto(
    string Id,
    string? Name,
    string Scope,
    string Role,
    string[]? Capabilities,
    string? TeamId,
    string? SourcePath,
    int? PeriodDays,
    decimal? LimitUsd,
    int? MaxJobsPerDay,
    int? MaxConcurrentJobs,
    long? MaxTokensPerMinute);

/// <summary>
/// Declarations read from one repo. The repo and commit are supplied by the caller for provenance,
/// but which project they belong to — and whether the repo is the tenant's central config repo — is
/// determined server-side and never taken from this payload.
/// </summary>
record ReconcileAgentsRequest(
    string RepoUrl,
    string? CommitSha,
    AgentIdentityDeclarationDto[] Declarations);

record ReconcileAgentsResponse(
    string[] Created,
    string[] Updated,
    string[] Disabled,
    string[] Warnings);

record AgentIdentityDto(
    string PrincipalId,
    string Slug,
    string? OwnerTeamId,
    string Source,
    string? SourceRef,
    string[] Capabilities,
    bool Enabled,
    DateTime CreatedAt);

record AgentUsageResponse(
    string PrincipalId,
    string Slug,
    decimal SpentUsd,
    int ActiveJobs,
    int JobsLast24h,
    AgentLimitDto[] Limits);

record AgentLimitDto(
    string SubjectType,
    int PeriodDays,
    decimal? LimitUsd,
    int? MaxJobsPerDay,
    int? MaxConcurrentJobs,
    long? MaxTokensPerMinute);

// --- Identity and authorization (phase 1) ---
record MeResponseTenant(string Id, string Name, string Slug, string Mode, string Status);
/// <summary>A team the caller belongs to, with the role held in it (phase 6).</summary>
record MeResponseTeam(string Id, string Name, string Slug, string Role);
record MeResponse(
    string PrincipalId, string DisplayName, string? Email,
    MeResponseTenant Tenant,
    MeResponseTeam[] Teams,
    /// <summary>Distinct team roles held anywhere in the tenant — what the caller can administer.</summary>
    string[] Roles,
    string[] Capabilities);
