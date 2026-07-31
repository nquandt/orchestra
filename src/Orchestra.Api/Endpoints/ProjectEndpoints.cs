using Orchestra.Data;
using Orchestra.Domain.Models;
using Orchestra.Orchestration.Services;

namespace Orchestra.Api.Endpoints;

/// <summary>Project + repo-branch-resolution endpoints extracted verbatim from Program.cs (ADR-13 part 2).</summary>
public static class ProjectEndpoints
{
    public static void Map(IEndpointRouteBuilder app)
    {
        app.MapGet("/api/projects", async (ProjectRepository projects, RepoRepository repos) =>
        {
            var list = await projects.ListAsync();
            var repoIdsByProject = await repos.GetRepoIdsByProjectAsync();
            return Results.Ok(list.Select(p => ToDto(p, repoIdsByProject.GetValueOrDefault(p.Id))));
        })
            .Produces<IEnumerable<ProjectDto>>();

        app.MapGet("/api/projects/{id}", async (string id, ProjectRepository projects, RepoRepository repos) =>
        {
            var project = await projects.GetByIdAsync(id);
            if (project is null) return Results.NotFound();
            var linked = await repos.GetForProjectAsync(id);
            return Results.Ok(ToDto(project, linked.Select(r => r.Id).ToList()));
        })
            .Produces<ProjectDto>()
            .Produces(StatusCodes.Status404NotFound);

        app.MapGet("/api/projects/{id}/usage", async (string id, ProjectRepository projects, JobRepository jobs) =>
        {
            if (await projects.GetByIdAsync(id) is null) return Results.NotFound();
            return Results.Ok(await jobs.GetUsageTotalsByProjectIdAsync(id));
        })
            .Produces<JobUsageTotals>()
            .Produces(StatusCodes.Status404NotFound);

        app.MapGet("/api/repos/default-branch", async (
            string repoUrl,
            JobProjectService jobProjects,
            string? projectId = null,
            string? credentialName = null) =>
        {
            if (string.IsNullOrWhiteSpace(repoUrl))
                return Results.BadRequest(new ErrorResponse("repoUrl is required"));

            try
            {
                var result = await jobProjects.ResolveDefaultBranchAsync(repoUrl, projectId, credentialName);
                return Results.Ok(new DefaultBranchResponse(result.Branch, result.Source));
            }
            catch (InvalidOperationException ex)
            {
                return Results.BadRequest(new ErrorResponse(ex.Message));
            }
        })
            .Produces<DefaultBranchResponse>()
            .Produces<ErrorResponse>(StatusCodes.Status400BadRequest);

        app.MapPost("/api/projects", async (CreateProjectRequest req, ProjectRepository projects, RepoRepository repos) =>
        {
            if (string.IsNullOrWhiteSpace(req.Name))
                return Results.BadRequest(new ErrorResponse("name is required"));

            var (linkedRepos, error) = await ResolveRepoIdsAsync(repos, req.RepoIds);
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
            await projects.CreateAsync(project);
            if (linkedRepos.Count > 0)
                await repos.SetProjectReposAsync(project.Id, linkedRepos.Select(r => r.Id));
            return Results.Created($"/api/projects/{project.Id}", ToDto(project, linkedRepos.Select(r => r.Id).ToList()));
        })
            .Produces<ProjectDto>(StatusCodes.Status201Created)
            .Produces<ErrorResponse>(StatusCodes.Status400BadRequest);

        app.MapMethods("/api/projects/{id}", new[] { "PATCH" }, async (
            string id, UpdateProjectRequest req, ProjectRepository projects, RepoRepository repos) =>
        {
            var project = await projects.GetByIdAsync(id);
            if (project is null) return Results.NotFound();
            if (RootProject.IsRoot(id))
                return Results.BadRequest(new ErrorResponse("The root (Unscoped) project cannot be edited."));

            if (!string.IsNullOrWhiteSpace(req.Name)) project.Name = req.Name.Trim();
            if (!string.IsNullOrWhiteSpace(req.DefaultModel)) project.DefaultModel = req.DefaultModel.Trim();
            if (!string.IsNullOrWhiteSpace(req.DefaultMode)) project.DefaultMode = req.DefaultMode.Trim();

            List<string>? repoIds = null;
            if (req.RepoIds is not null)
            {
                var (linkedRepos, error) = await ResolveRepoIdsAsync(repos, req.RepoIds);
                if (error is not null) return Results.BadRequest(new ErrorResponse(error));
                await repos.SetProjectReposAsync(id, linkedRepos.Select(r => r.Id));
                repoIds = linkedRepos.Select(r => r.Id).ToList();

                // Keep legacy fields in sync with the repo set.
                var first = linkedRepos.FirstOrDefault();
                project.RepoUrl = first?.Url ?? string.Empty;
                project.Branch = first?.DefaultBranch ?? OrchestraDefaults.DefaultBranch;
            }

            await projects.UpdateAsync(project);
            repoIds ??= (await repos.GetForProjectAsync(id)).Select(r => r.Id).ToList();
            return Results.Ok(ToDto(project, repoIds));
        })
            .Produces<ProjectDto>()
            .Produces(StatusCodes.Status404NotFound)
            .Produces<ErrorResponse>(StatusCodes.Status400BadRequest);
    }

    private static async Task<(List<Repo> Repos, string? Error)> ResolveRepoIdsAsync(
        RepoRepository repos, string[]? repoIds)
    {
        var resolved = new List<Repo>();
        foreach (var repoId in (repoIds ?? []).Distinct())
        {
            var repo = await repos.GetByIdAsync(repoId);
            if (repo is null) return (resolved, $"Repo not found: {repoId}");
            resolved.Add(repo);
        }
        return (resolved, null);
    }

    private static ProjectDto ToDto(Project p, List<string>? repoIds) => new(
        p.Id, p.Name, p.RepoUrl, p.Branch, p.DefaultModel, p.DefaultMode, p.CreatedAt,
        repoIds?.ToArray() ?? []);
}
