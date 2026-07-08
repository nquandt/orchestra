using Orchestra.Data;
using Orchestra.Domain.Models;
using Orchestra.Orchestration.Services;

namespace Orchestra.Api.Endpoints;

/// <summary>Project + repo-branch-resolution endpoints extracted verbatim from Program.cs (ADR-13 part 2).</summary>
public static class ProjectEndpoints
{
    public static void Map(IEndpointRouteBuilder app)
    {
        app.MapGet("/api/projects", async (ProjectRepository projects) =>
            await projects.ListAsync())
            .Produces<IEnumerable<Project>>();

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

        app.MapPost("/api/projects", async (CreateProjectRequest req, ProjectRepository projects) =>
        {
            var project = new Project
            {
                Name = req.Name,
                RepoUrl = req.RepoUrl,
                Branch = req.Branch ?? OrchestraDefaults.DefaultBranch,
                DefaultModel = req.DefaultModel ?? OrchestraDefaults.Model,
            };
            await projects.CreateAsync(project);
            return Results.Created($"/api/projects/{project.Id}", project);
        })
            .Produces<Project>(StatusCodes.Status201Created);
    }
}
