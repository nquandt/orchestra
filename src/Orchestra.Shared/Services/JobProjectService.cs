using Microsoft.Extensions.Logging;
using Orchestra.Shared.Data;
using Orchestra.Shared.Models;

namespace Orchestra.Shared.Services;

/// <summary>
/// Ensures every job has a project for ORCA_PROJECT_ID and task board grouping.
/// </summary>
public class JobProjectService
{
    private readonly ProjectRepository _projects;
    private readonly JobRepository _jobs;
    private readonly ILogger<JobProjectService> _logger;

    public JobProjectService(
        ProjectRepository projects,
        JobRepository jobs,
        ILogger<JobProjectService> logger)
    {
        _projects = projects;
        _jobs = jobs;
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

        var existing = await _projects.GetByRepoUrlAsync(job.RepoUrl);
        if (existing is not null)
        {
            job.ProjectId = existing.Id;
            await _jobs.UpdateAsync(job);
            _logger.LogInformation("Linked job {JobId} to existing project {ProjectId}", job.Id, existing.Id);
            return existing.Id;
        }

        var project = new Project
        {
            Name = DeriveProjectName(job.RepoUrl),
            RepoUrl = job.RepoUrl.Trim(),
            Branch = job.Branch,
        };
        await _projects.CreateAsync(project);
        job.ProjectId = project.Id;
        await _jobs.UpdateAsync(job);
        _logger.LogInformation("Created project {ProjectId} for job {JobId} ({Repo})", project.Id, job.Id, job.RepoUrl);
        return project.Id;
    }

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
