using Orchestra.Api.Identity;
using Orchestra.Data;
using Orchestra.Domain.Models;
using Orchestra.Orchestration.Services;

namespace Orchestra.Api.Endpoints;

/// <summary>Project + repo-branch-resolution endpoints extracted verbatim from Program.cs (ADR-13 part 2).</summary>
public static class ProjectEndpoints
{
    public static void Map(IEndpointRouteBuilder app)
    {
        app.MapGet("/api/projects", async (ProjectRepository projects, RepoRepository repos, IRequestScope scopes) =>
        {
            var scope = await scopes.GetAsync();
            if (scope is null) return Results.Unauthorized();

            var list = await projects.ListAsync(scope);
            var repoIdsByProject = await repos.GetRepoIdsByProjectAsync(scope);
            return Results.Ok(list.Select(p => ToDto(p, repoIdsByProject.GetValueOrDefault(p.Id))));
        })
            .Produces<IEnumerable<ProjectDto>>();

        app.MapGet("/api/projects/{id}", async (string id, ProjectRepository projects, RepoRepository repos, IRequestScope scopes) =>
        {
            var scope = await scopes.GetAsync();
            if (scope is null) return Results.Unauthorized();

            var project = await projects.GetByIdAsync(scope, id);
            if (project is null) return Results.NotFound();
            var linked = await repos.GetForProjectAsync(scope, id);
            return Results.Ok(ToDto(project, linked.Select(r => r.Id).ToList()));
        })
            .Produces<ProjectDto>()
            .Produces(StatusCodes.Status404NotFound);

        app.MapGet("/api/projects/{id}/usage", async (string id, ProjectRepository projects, JobRepository jobs, IRequestScope scopes) =>
        {
            var scope = await scopes.GetAsync();
            if (scope is null) return Results.Unauthorized();

            if (await projects.GetByIdAsync(scope, id) is null) return Results.NotFound();
            return Results.Ok(await jobs.GetUsageTotalsByProjectIdAsync(scope, id));
        })
            .Produces<JobUsageTotals>()
            .Produces(StatusCodes.Status404NotFound);

        app.MapGet("/api/repos/default-branch", async (
            string repoUrl,
            JobProjectService jobProjects,
            IRequestScope scopes,
            string? projectId = null,
            string? credentialName = null) =>
        {
            var scope = await scopes.GetAsync();
            if (scope is null) return Results.Unauthorized();

            if (string.IsNullOrWhiteSpace(repoUrl))
                return Results.BadRequest(new ErrorResponse("repoUrl is required"));

            try
            {
                var result = await jobProjects.ResolveDefaultBranchAsync(scope, repoUrl, projectId, credentialName);
                return Results.Ok(new DefaultBranchResponse(result.Branch, result.Source));
            }
            catch (InvalidOperationException ex)
            {
                return Results.BadRequest(new ErrorResponse(ex.Message));
            }
        })
            .Produces<DefaultBranchResponse>()
            .Produces<ErrorResponse>(StatusCodes.Status400BadRequest);

        app.MapPost("/api/projects", async (CreateProjectRequest req, ProjectRepository projects, RepoRepository repos, IRequestScope scopes) =>
        {
            var scope = await scopes.GetAsync();
            if (scope is null) return Results.Unauthorized();

            if (string.IsNullOrWhiteSpace(req.Name))
                return Results.BadRequest(new ErrorResponse("name is required"));

            var (linkedRepos, error) = await ResolveRepoIdsAsync(repos, scope, req.RepoIds);
            if (error is not null) return Results.BadRequest(new ErrorResponse(error));

            // Legacy RepoUrl/Branch stay populated (first linked repo wins) so existing
            // read paths keep working during the registry migration.
            var first = linkedRepos.FirstOrDefault();
            var project = new Project
            {
                Name = req.Name.Trim(),
                RepoUrl = first?.Url ?? req.RepoUrl ?? string.Empty,
                Branch = first?.DefaultBranch ?? req.Branch ?? OrchestraDefaults.DefaultBranch,
                DefaultModel = req.DefaultModel ?? OrchestraDefaults.Model,
                DefaultMode = string.IsNullOrWhiteSpace(req.DefaultMode) ? "wait-for-human" : req.DefaultMode,
            };
            await projects.CreateAsync(scope, project);
            if (linkedRepos.Count > 0)
                await repos.SetProjectReposAsync(scope, project.Id, linkedRepos.Select(r => r.Id));
            return Results.Created($"/api/projects/{project.Id}", ToDto(project, linkedRepos.Select(r => r.Id).ToList()));
        })
            .Produces<ProjectDto>(StatusCodes.Status201Created)
            .Produces<ErrorResponse>(StatusCodes.Status400BadRequest);

        app.MapMethods("/api/projects/{id}", new[] { "PATCH" }, async (
            string id, UpdateProjectRequest req, ProjectRepository projects, RepoRepository repos, IRequestScope scopes) =>
        {
            var scope = await scopes.GetAsync();
            if (scope is null) return Results.Unauthorized();

            var project = await projects.GetByIdAsync(scope, id);
            if (project is null) return Results.NotFound();
            if (RootProject.IsRoot(id))
                return Results.BadRequest(new ErrorResponse("The root (Unscoped) project cannot be edited."));

            if (!string.IsNullOrWhiteSpace(req.Name)) project.Name = req.Name.Trim();
            if (!string.IsNullOrWhiteSpace(req.DefaultModel)) project.DefaultModel = req.DefaultModel.Trim();
            if (!string.IsNullOrWhiteSpace(req.DefaultMode)) project.DefaultMode = req.DefaultMode.Trim();

            List<string>? repoIds = null;
            if (req.RepoIds is not null)
            {
                var (linkedRepos, error) = await ResolveRepoIdsAsync(repos, scope, req.RepoIds);
                if (error is not null) return Results.BadRequest(new ErrorResponse(error));
                await repos.SetProjectReposAsync(scope, id, linkedRepos.Select(r => r.Id));
                repoIds = linkedRepos.Select(r => r.Id).ToList();

                // Keep legacy fields in sync with the repo set.
                var first = linkedRepos.FirstOrDefault();
                project.RepoUrl = first?.Url ?? string.Empty;
                project.Branch = first?.DefaultBranch ?? OrchestraDefaults.DefaultBranch;
            }

            await projects.UpdateAsync(scope, project);
            repoIds ??= (await repos.GetForProjectAsync(scope, id)).Select(r => r.Id).ToList();
            return Results.Ok(ToDto(project, repoIds));
        })
            .Produces<ProjectDto>()
            .Produces(StatusCodes.Status404NotFound)
            .Produces<ErrorResponse>(StatusCodes.Status400BadRequest);

        MapGrants(app);
    }

    /// <summary>
    /// Explicit per-principal access to a project, for people outside the owning team.
    /// Managed by a team owner/admin or a project <c>admin</c> grant (permission rules table).
    /// </summary>
    private static void MapGrants(IEndpointRouteBuilder app)
    {
        app.MapGet("/api/projects/{id}/grants", async (
            string id, ProjectRepository projects, ProjectGrantRepository grants, IRequestScope scopes) =>
        {
            var scope = await scopes.GetAsync();
            if (scope is null) return Results.Unauthorized();

            if (await projects.GetByIdAsync(scope, id) is null) return Results.NotFound();

            var list = await grants.ListForProjectAsync(scope, id);
            return Results.Ok(list.Select(g => new ProjectGrantDto(
                g.PrincipalId, g.Role, g.GrantedByPrincipalId, g.CreatedAt)));
        })
            .Produces<IEnumerable<ProjectGrantDto>>()
            .Produces(StatusCodes.Status404NotFound);

        app.MapPost("/api/projects/{id}/grants", async (
            string id,
            CreateProjectGrantRequest req,
            ProjectRepository projects,
            ProjectGrantRepository grants,
            TeamRepository teams,
            PrincipalRepository principals,
            AuditRepository audit,
            IRequestScope scopes) =>
        {
            var scope = await scopes.GetAsync();
            if (scope is null) return Results.Unauthorized();

            var project = await projects.GetByIdAsync(scope, id);
            if (project is null) return Results.NotFound();
            if (await RequireProjectAdminAsync(scope, project, teams, grants) is { } denied) return denied;

            var role = GrantRoles.Normalize(req.Role);
            if (role is null)
                return Results.BadRequest(new ErrorResponse($"role must be one of: {string.Join(", ", GrantRoles.All)}"));
            if (string.IsNullOrWhiteSpace(req.PrincipalId))
                return Results.BadRequest(new ErrorResponse("principalId is required"));
            if (await principals.GetByIdAsync(scope.TenantId, req.PrincipalId) is null)
                return Results.BadRequest(new ErrorResponse($"Unknown principal '{req.PrincipalId}' in this tenant."));

            await grants.UpsertAsync(scope, id, req.PrincipalId, role, scope.PrincipalId);

            await audit.AppendAsync(scope, new AuditEvent
            {
                ActorType = ActorTypes.User,
                ActorId = scope.PrincipalId,
                Action = AuditActions.ProjectGrantIssued,
                SubjectType = AuditSubjectTypes.ProjectGrant,
                SubjectId = $"{id}:{req.PrincipalId}",
                AfterJson = $"{{\"role\":\"{role}\"}}",
                Origin = Origins.Api,
            });

            return Results.Ok(new ProjectGrantDto(req.PrincipalId, role, scope.PrincipalId, DateTime.UtcNow));
        })
            .Produces<ProjectGrantDto>()
            .Produces<ErrorResponse>(StatusCodes.Status400BadRequest)
            .Produces(StatusCodes.Status403Forbidden)
            .Produces(StatusCodes.Status404NotFound);

        app.MapDelete("/api/projects/{id}/grants/{principalId}", async (
            string id,
            string principalId,
            ProjectRepository projects,
            ProjectGrantRepository grants,
            TeamRepository teams,
            AuditRepository audit,
            IRequestScope scopes) =>
        {
            var scope = await scopes.GetAsync();
            if (scope is null) return Results.Unauthorized();

            var project = await projects.GetByIdAsync(scope, id);
            if (project is null) return Results.NotFound();
            if (await RequireProjectAdminAsync(scope, project, teams, grants) is { } denied) return denied;

            if (!await grants.DeleteAsync(scope, id, principalId)) return Results.NotFound();

            await audit.AppendAsync(scope, new AuditEvent
            {
                ActorType = ActorTypes.User,
                ActorId = scope.PrincipalId,
                Action = AuditActions.ProjectGrantRevoked,
                SubjectType = AuditSubjectTypes.ProjectGrant,
                SubjectId = $"{id}:{principalId}",
                Origin = Origins.Api,
            });

            return Results.NoContent();
        })
            .Produces(StatusCodes.Status204NoContent)
            .Produces(StatusCodes.Status403Forbidden)
            .Produces(StatusCodes.Status404NotFound);
    }

    /// <summary>
    /// 403 unless the caller administers the project: owner/admin of the owning team, or holder of a
    /// project <c>admin</c> grant. Called only after readability produced a 404, so a refusal here is
    /// owed to someone who can already see the project.
    /// </summary>
    private static async Task<IResult?> RequireProjectAdminAsync(
        AccessScope scope, Project project, TeamRepository teams, ProjectGrantRepository grants)
    {
        if (scope.IsSystem) return null;
        if (string.IsNullOrEmpty(scope.PrincipalId)) return Deny();

        if (!string.IsNullOrEmpty(project.TeamId))
        {
            var membership = await teams.GetMemberAsync(scope, project.TeamId, scope.PrincipalId);
            if (TeamRoles.CanAdminister(membership?.Role)) return null;
        }

        var grant = await grants.GetAsync(scope, project.Id, scope.PrincipalId);
        if (string.Equals(grant?.Role, GrantRoles.Admin, StringComparison.OrdinalIgnoreCase)) return null;

        return Deny();

        static IResult Deny() => Results.Json(
            new ErrorResponse("Managing project grants requires the 'owner' or 'admin' role in the owning team, or an 'admin' grant on the project."),
            statusCode: StatusCodes.Status403Forbidden);
    }

    private static async Task<(List<Repo> Repos, string? Error)> ResolveRepoIdsAsync(
        RepoRepository repos, AccessScope scope, string[]? repoIds)
    {
        var resolved = new List<Repo>();
        foreach (var repoId in (repoIds ?? []).Distinct())
        {
            var repo = await repos.GetByIdAsync(scope, repoId);
            if (repo is null) return (resolved, $"Repo not found: {repoId}");
            resolved.Add(repo);
        }
        return (resolved, null);
    }

    private static ProjectDto ToDto(Project p, List<string>? repoIds) => new(
        p.Id, p.Name, p.RepoUrl, p.Branch, p.DefaultModel, p.DefaultMode, p.CreatedAt,
        repoIds?.ToArray() ?? []);
}
