using Microsoft.Extensions.Logging;
using Orchestra.Data;
using Orchestra.Domain.Models;

namespace Orchestra.Orchestration.Services;

/// <summary>
/// Ensures every job has a project for ORCA_PROJECT_ID and task board grouping.
/// </summary>
public class JobProjectService
{
    private readonly ProjectRepository _projects;
    private readonly JobRepository _jobs;
    private readonly RepoBranchResolver _branchResolver;
    private readonly CredentialService _credentials;
    private readonly ILogger<JobProjectService> _logger;

    public JobProjectService(
        ProjectRepository projects,
        JobRepository jobs,
        RepoBranchResolver branchResolver,
        CredentialService credentials,
        ILogger<JobProjectService> logger)
    {
        _projects = projects;
        _jobs = jobs;
        _branchResolver = branchResolver;
        _credentials = credentials;
        _logger = logger;
    }

    /// <summary>
    /// Returns the job's project ID, creating or linking a project by repo URL when missing.
    /// Persists <see cref="Job.ProjectId"/> on the job row when updated.
    /// </summary>
    public async Task<string?> EnsureProjectForJobAsync(Job job)
    {
        if (!string.IsNullOrEmpty(job.ProjectId))
            return job.ProjectId;

        if (string.IsNullOrWhiteSpace(job.RepoUrl))
            return null;

        // The job was loaded through a scope; the project it belongs to is in the same tenant.
        var scope = AccessScope.Of(job);

        var existing = await _projects.GetByRepoUrlAsync(scope, job.RepoUrl);
        if (existing is not null)
        {
            job.ProjectId = existing.Id;
            await _jobs.UpdateAsync(scope, job);
            _logger.LogInformation("Linked job {JobId} to existing project {ProjectId}", job.Id, existing.Id);
            return existing.Id;
        }

        var project = new Project
        {
            Name = DeriveProjectName(job.RepoUrl),
            RepoUrl = job.RepoUrl.Trim(),
            Branch = RepoBranchResolver.IsDefaultBranch(job.Branch)
                ? OrchestraDefaults.DefaultBranch
                : job.Branch,
        };
        await _projects.CreateAsync(scope, project);
        job.ProjectId = project.Id;
        await _jobs.UpdateAsync(scope, job);
        _logger.LogInformation("Created project {ProjectId} for job {JobId} ({Repo})", project.Id, job.Id, job.RepoUrl);
        return project.Id;
    }

    /// <summary>
    /// Resolves <see cref="Job.Branch"/> when the caller chose the default/auto option.
    /// </summary>
    public async Task ResolveJobBranchAsync(Job job, string? requestedBranch, CancellationToken ct = default)
    {
        var scope = AccessScope.Of(job);

        if (!RepoBranchResolver.IsDefaultBranch(requestedBranch))
        {
            job.Branch = requestedBranch!.Trim();
            await _jobs.UpdateAsync(scope, job);
            return;
        }

        var resolved = await ResolveDefaultBranchAsync(
            scope,
            job.RepoUrl,
            job.ProjectId,
            job.CredentialName,
            ct);

        job.Branch = resolved.Branch;
        await _jobs.UpdateAsync(scope, job);
        _logger.LogInformation(
            "Job {JobId} branch resolved to {Branch} via {Source}",
            job.Id, resolved.Branch, resolved.Source);

        if (!string.IsNullOrEmpty(job.ProjectId)
            && !string.Equals(resolved.Source, "project", StringComparison.OrdinalIgnoreCase))
        {
            var project = await _projects.GetByIdAsync(scope, job.ProjectId);
            if (project is not null && ShouldLearnProjectBranch(project.Branch, resolved.Branch))
            {
                await _projects.UpdateBranchAsync(scope, job.ProjectId, resolved.Branch);
                _logger.LogInformation(
                    "Updated project {ProjectId} branch to {Branch}",
                    job.ProjectId, resolved.Branch);
            }
        }
    }

    /// <summary>
    /// Preview default branch for a repo before creating a job.
    /// </summary>
    public async Task<BranchDiscoveryResult> ResolveDefaultBranchAsync(
        AccessScope scope,
        string repoUrl,
        string? projectId,
        string? credentialName,
        CancellationToken ct = default)
    {
        if (string.IsNullOrWhiteSpace(repoUrl))
            throw new InvalidOperationException("Repo URL is required to resolve the default branch.");

        Project? project = null;
        if (!string.IsNullOrEmpty(projectId))
            project = await _projects.GetByIdAsync(scope, projectId);
        project ??= await _projects.GetByRepoUrlAsync(scope, repoUrl);

        var credential = await _credentials.ResolveCredentialAsync(credentialName, repoUrl, ct);
        var remote = await _branchResolver.DiscoverAsync(repoUrl, credential, ct);
        if (remote is not null)
            return remote;

        if (project is not null && !RepoBranchResolver.IsDefaultBranch(project.Branch))
            return new BranchDiscoveryResult(project.Branch, "project");

        throw new InvalidOperationException(
            $"Could not discover the default branch for {repoUrl}. " +
            "Specify an explicit branch or configure git credentials for private repos.");
    }

    private static bool ShouldLearnProjectBranch(string? currentBranch, string discoveredBranch) =>
        RepoBranchResolver.IsDefaultBranch(currentBranch)
        || string.Equals(currentBranch, "main", StringComparison.OrdinalIgnoreCase)
            && !string.Equals(discoveredBranch, "main", StringComparison.OrdinalIgnoreCase);

    internal static string DeriveProjectName(string repoUrl)
    {
        if (Uri.TryCreate(repoUrl.Trim(), UriKind.Absolute, out var uri))
        {
            var path = uri.AbsolutePath.Trim('/');
            if (!string.IsNullOrEmpty(path))
            {
                var segments = path.Split('/', StringSplitOptions.RemoveEmptyEntries);
                if (segments.Length >= 2)
                    return $"{segments[^2]}/{segments[^1]}";
                if (segments.Length == 1)
                    return segments[0];
            }
            if (!string.IsNullOrEmpty(uri.Host))
                return uri.Host;
        }

        return repoUrl.Length > 80 ? repoUrl[..80] : repoUrl;
    }
}
