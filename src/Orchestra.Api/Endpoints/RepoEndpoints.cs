using Orchestra.Api.Identity;
using Orchestra.Data;
using Orchestra.Domain.Models;
using Orchestra.Orchestration.Services;

namespace Orchestra.Api.Endpoints;

/// <summary>Repo registry CRUD (spec/openspecs/projects-and-repos.md Phase A).</summary>
public static class RepoEndpoints
{
    public static void Map(IEndpointRouteBuilder app)
    {
        app.MapGet("/api/repos", async (RepoRepository repos, IRequestScope scopes) =>
        {
            var scope = await scopes.GetAsync();
            if (scope is null) return Results.Unauthorized();
            return Results.Ok(await repos.ListAsync(scope));
        })
            .Produces<IEnumerable<Repo>>();

        app.MapGet("/api/repos/{id}", async (string id, RepoRepository repos, IRequestScope scopes) =>
        {
            var scope = await scopes.GetAsync();
            if (scope is null) return Results.Unauthorized();

            var repo = await repos.GetByIdAsync(scope, id);
            return repo is null ? Results.NotFound() : Results.Ok(repo);
        })
            .Produces<Repo>()
            .Produces(StatusCodes.Status404NotFound);

        app.MapPost("/api/repos", async (CreateRepoRequest req, RepoRepository repos, JobProjectService jobProjects, IRequestScope scopes) =>
        {
            var scope = await scopes.GetAsync();
            if (scope is null) return Results.Unauthorized();

            if (string.IsNullOrWhiteSpace(req.Url))
                return Results.BadRequest(new ErrorResponse("url is required"));

            var name = string.IsNullOrWhiteSpace(req.Name) ? Repo.SlugFromUrl(req.Url) : req.Name.Trim();
            if (await repos.GetByNameAsync(scope, name) is not null)
                return Results.Conflict(new ErrorResponse($"A repo named '{name}' already exists."));

            var repo = new Repo
            {
                Name = name,
                Url = req.Url.Trim(),
                CredentialName = NullIfBlank(req.CredentialName),
                Description = NullIfBlank(req.Description),
                Provider = Repo.InferProvider(req.Url),
            };

            if (!string.IsNullOrWhiteSpace(req.DefaultBranch) && !RepoBranchResolver.IsDefaultBranch(req.DefaultBranch))
            {
                repo.DefaultBranch = req.DefaultBranch.Trim();
            }
            else
            {
                // Resolve the real default branch up front; fall back to the sentinel-free default.
                try
                {
                    var resolved = await jobProjects.ResolveDefaultBranchAsync(scope, repo.Url, null, repo.CredentialName);
                    repo.DefaultBranch = resolved.Branch;
                }
                catch (InvalidOperationException ex)
                {
                    return Results.BadRequest(new ErrorResponse(
                        $"Could not resolve default branch for {repo.Url}: {ex.Message}. Specify defaultBranch explicitly or fix the credential."));
                }
            }

            await repos.CreateAsync(scope, repo);
            return Results.Created($"/api/repos/{repo.Id}", repo);
        })
            .Produces<Repo>(StatusCodes.Status201Created)
            .Produces<ErrorResponse>(StatusCodes.Status400BadRequest)
            .Produces<ErrorResponse>(StatusCodes.Status409Conflict);

        app.MapMethods("/api/repos/{id}", new[] { "PATCH" }, async (string id, UpdateRepoRequest req, RepoRepository repos, IRequestScope scopes) =>
        {
            var scope = await scopes.GetAsync();
            if (scope is null) return Results.Unauthorized();

            var repo = await repos.GetByIdAsync(scope, id);
            if (repo is null) return Results.NotFound();

            if (!string.IsNullOrWhiteSpace(req.Name) && !req.Name.Trim().Equals(repo.Name, StringComparison.Ordinal))
            {
                var name = req.Name.Trim();
                if (await repos.GetByNameAsync(scope, name) is not null)
                    return Results.Conflict(new ErrorResponse($"A repo named '{name}' already exists."));
                repo.Name = name;
            }
            if (!string.IsNullOrWhiteSpace(req.Url))
            {
                repo.Url = req.Url.Trim();
                repo.Provider = Repo.InferProvider(repo.Url);
            }
            if (!string.IsNullOrWhiteSpace(req.DefaultBranch)) repo.DefaultBranch = req.DefaultBranch.Trim();
            // Empty string clears the credential (back to host inference); null leaves it untouched.
            if (req.CredentialName is not null) repo.CredentialName = NullIfBlank(req.CredentialName);
            if (req.Description is not null) repo.Description = NullIfBlank(req.Description);

            await repos.UpdateAsync(scope, repo);
            return Results.Ok(repo);
        })
            .Produces<Repo>()
            .Produces(StatusCodes.Status404NotFound)
            .Produces<ErrorResponse>(StatusCodes.Status409Conflict);

        app.MapDelete("/api/repos/{id}", async (string id, RepoRepository repos, IRequestScope scopes) =>
        {
            var scope = await scopes.GetAsync();
            if (scope is null) return Results.Unauthorized();

            var repo = await repos.GetByIdAsync(scope, id);
            if (repo is null) return Results.NotFound();

            var links = await repos.CountProjectLinksAsync(scope, id);
            if (links > 0)
                return Results.Conflict(new ErrorResponse(
                    $"Repo is linked to {links} project(s) — unlink it from those projects first."));

            await repos.DeleteAsync(scope, id);
            return Results.NoContent();
        })
            .Produces(StatusCodes.Status204NoContent)
            .Produces(StatusCodes.Status404NotFound)
            .Produces<ErrorResponse>(StatusCodes.Status409Conflict);

        // Verify URL + credential reachability (ls-remote round trip).
        app.MapPost("/api/repos/{id}/verify", async (string id, RepoRepository repos, JobProjectService jobProjects, IRequestScope scopes) =>
        {
            var scope = await scopes.GetAsync();
            if (scope is null) return Results.Unauthorized();

            var repo = await repos.GetByIdAsync(scope, id);
            if (repo is null) return Results.NotFound();
            try
            {
                var resolved = await jobProjects.ResolveDefaultBranchAsync(scope, repo.Url, null, repo.CredentialName);
                return Results.Ok(new DefaultBranchResponse(resolved.Branch, resolved.Source));
            }
            catch (InvalidOperationException ex)
            {
                return Results.BadRequest(new ErrorResponse(ex.Message));
            }
        })
            .Produces<DefaultBranchResponse>()
            .Produces<ErrorResponse>(StatusCodes.Status400BadRequest)
            .Produces(StatusCodes.Status404NotFound);
    }

    private static string? NullIfBlank(string? s) => string.IsNullOrWhiteSpace(s) ? null : s.Trim();
}
