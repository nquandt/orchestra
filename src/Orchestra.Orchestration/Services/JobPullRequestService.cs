using System.Text.Json;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Logging;
using Orchestra.Data;
using Orchestra.Domain.Models;

namespace Orchestra.Orchestration.Services;

/// <summary>
/// Creates pull requests for completed jobs with pushed commits.
/// Used by the API (manual) and Processor (automatic on job completion).
/// </summary>
public class JobPullRequestService
{
    private readonly PullRequestService _prService;
    private readonly JobProjectService _jobProjects;
    private readonly CredentialService _creds;
    private readonly PrEventHandler _prEvents;
    private readonly IConfiguration _config;
    private readonly ILogger<JobPullRequestService> _logger;

    public JobPullRequestService(
        PullRequestService prService,
        JobProjectService jobProjects,
        CredentialService creds,
        PrEventHandler prEvents,
        IConfiguration config,
        ILogger<JobPullRequestService> logger)
    {
        _prService = prService;
        _jobProjects = jobProjects;
        _creds = creds;
        _prEvents = prEvents;
        _config = config;
        _logger = logger;
    }

    public bool IsAutoCreateEnabled() =>
        _config.GetValue("Orchestra:AutoCreatePullRequest", true);

    public bool ShouldAutoCreate(Job job, string? handoffData = null) =>
        JobLifecycle.ShouldAttemptAutoPullRequest(job, handoffData, IsAutoCreateEnabled());

    public async Task<PullRequestResult?> TryAutoCreateAsync(
        Job job,
        JobRepository jobs,
        JobEventRepository jobEvents,
        TaskRepository? tasks = null,
        string? handoffData = null,
        CancellationToken ct = default)
    {
        if (!ShouldAutoCreate(job, handoffData)) return null;

        var prTitle = await ResolvePrTitleAsync(job, tasks, handoffData, ct);
        return await TryCreateAsync(job, jobs, jobEvents, tasks, prTitle, descriptionOverride: null, automated: true, ct);
    }

    public async Task<PullRequestResult?> TryCreateAsync(
        Job job,
        JobRepository jobs,
        JobEventRepository jobEvents,
        TaskRepository? tasks = null,
        string? titleOverride = null,
        string? descriptionOverride = null,
        bool automated = false,
        CancellationToken ct = default)
    {
        if (!string.IsNullOrEmpty(job.PrUrl))
            return new PullRequestResult(job.PrUrl, null, "existing");

        if (string.IsNullOrEmpty(job.GitCommitSha))
        {
            var events = await jobEvents.GetByJobIdAsync(job.Id);
            if (JobLifecycle.HydrateGitFromEvents(job, events))
                await jobs.UpdateAsync(job);
        }

        job.WorkBranch ??= JobSessionKinds.IsRemote(job) ? job.Branch : $"orchestra/{job.Id}";
        if (string.IsNullOrEmpty(job.GitCommitSha))
            return null;

        titleOverride ??= await ResolvePrTitleAsync(job, tasks, handoffData: null, ct);

        if (RepoBranchResolver.IsDefaultBranch(job.Branch))
            await _jobProjects.ResolveJobBranchAsync(job, job.Branch, ct);

        // Remote sessions run on the feature branch itself: PR source is that branch
        // and the target is the repo's default branch (job.Branch doubles as the
        // clone/source branch for remote sessions, so retarget it for the PR).
        if (JobSessionKinds.IsRemote(job) && string.Equals(job.WorkBranch, job.Branch, StringComparison.OrdinalIgnoreCase))
        {
            var resolved = await _jobProjects.ResolveDefaultBranchAsync(job.RepoUrl, job.ProjectId, job.CredentialName, ct);
            if (string.Equals(resolved.Branch, job.WorkBranch, StringComparison.OrdinalIgnoreCase))
            {
                _logger.LogWarning("Remote session {JobId}: branch {Branch} is the default branch — cannot open PR", job.Id, job.Branch);
                return null;
            }
            job.Branch = resolved.Branch;
        }

        var credential = await _creds.ResolveCredentialAsync(job.CredentialName, job.RepoUrl, ct);
        if (credential is null)
        {
            _logger.LogWarning("No git credential configured for job {JobId} — skipping PR", job.Id);
            return null;
        }

        try
        {
            var result = await _prService.CreatePullRequestAsync(
                job, credential, titleOverride, descriptionOverride, ct);

            job.WorkBranch ??= $"orchestra/{job.Id}";

            await jobEvents.AppendAsync(new JobEvent
            {
                Id = Guid.NewGuid().ToString("N")[..12],
                JobId = job.Id,
                EventType = "pr.created",
                Data = JsonSerializer.Serialize(new
                {
                    type = "pr.created",
                    jobId = job.Id,
                    url = result.Url,
                    prId = result.PrId,
                    provider = result.Provider,
                    sourceBranch = job.WorkBranch,
                    targetBranch = job.Branch,
                    auto = automated,
                }),
                CreatedAt = DateTime.UtcNow
            });

            if (tasks is not null)
                await _prEvents.OnPrCreatedAsync(job, result, jobs, tasks, jobEvents, ct);
            else
            {
                job.PrUrl = result.Url;
                job.PrId = result.PrId;
                job.PrProvider = result.Provider;
                job.PrStatus = "open";
                job.PrStatusCheckedAt = DateTime.UtcNow;
                await jobs.UpdateAsync(job);
            }

            _logger.LogInformation("Created PR for job {JobId}: {Url}", job.Id, result.Url);
            return result;
        }
        catch (Exception ex)
        {
            _logger.LogError(ex, "Failed to create PR for job {JobId}", job.Id);
            await jobEvents.AppendAsync(new JobEvent
            {
                Id = Guid.NewGuid().ToString("N")[..12],
                JobId = job.Id,
                EventType = "pr.failed",
                Data = JsonSerializer.Serialize(new { type = "pr.failed", jobId = job.Id, error = ex.Message }),
                CreatedAt = DateTime.UtcNow
            });
            throw;
        }
    }

    private static async Task<string> ResolvePrTitleAsync(
        Job job,
        TaskRepository? tasks,
        string? handoffData,
        CancellationToken ct)
    {
        string? taskTitle = null;
        if (tasks is not null && !string.IsNullOrEmpty(job.TaskId))
        {
            var task = await tasks.GetByIdAsync(job.TaskId);
            taskTitle = task?.Title;
        }

        return JobLifecycle.ResolvePrTitle(job, handoffData, taskTitle);
    }
}
