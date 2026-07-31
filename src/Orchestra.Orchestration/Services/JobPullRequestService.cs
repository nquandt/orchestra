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

        var prTitle = await ResolvePrTitleAsync(AccessScope.Of(job), job, tasks, handoffData, ct);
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
        // The job was loaded through a scope; its events, task, and project share its tenant.
        var scope = AccessScope.Of(job);

        if (!string.IsNullOrEmpty(job.PrUrl))
            return new PullRequestResult(job.PrUrl, null, "existing");

        if (string.IsNullOrEmpty(job.GitCommitSha))
        {
            var events = await jobEvents.GetByJobIdAsync(scope, job.Id);
            if (JobLifecycle.HydrateGitFromEvents(job, events))
                await jobs.UpdateAsync(scope, job);
        }

        job.WorkBranch ??= JobSessionKinds.IsRemote(job) ? job.Branch : $"orchestra/{job.Id}";
        if (string.IsNullOrEmpty(job.GitCommitSha))
            return null;

        titleOverride ??= await ResolvePrTitleAsync(scope, job, tasks, handoffData: null, ct);

        if (RepoBranchResolver.IsDefaultBranch(job.Branch))
            await _jobProjects.ResolveJobBranchAsync(job, job.Branch, ct);

        // Remote sessions run on the feature branch itself: PR source is that branch
        // and the target is the repo's default branch (job.Branch doubles as the
        // clone/source branch for remote sessions, so retarget it for the PR).
        if (JobSessionKinds.IsRemote(job) && string.Equals(job.WorkBranch, job.Branch, StringComparison.OrdinalIgnoreCase))
        {
            var resolved = await _jobProjects.ResolveDefaultBranchAsync(scope, job.RepoUrl, job.ProjectId, job.CredentialName, ct);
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

            await jobEvents.AppendAsync(scope, new JobEvent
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
                await jobs.UpdateAsync(scope, job);
            }

            _logger.LogInformation("Created PR for job {JobId}: {Url}", job.Id, result.Url);
            return result;
        }
        catch (Exception ex)
        {
            _logger.LogError(ex, "Failed to create PR for job {JobId}", job.Id);
            await jobEvents.AppendAsync(scope, new JobEvent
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

    /// <summary>
    /// Multi-repo jobs/sessions (web-portal-agent.md Phase W4): one PR per repo
    /// that pushed commits. Per-repo PR urls persist in the job's repo snapshot
    /// (ReposJson); the first created PR also fills the legacy PrUrl fields.
    /// </summary>
    public async Task<List<JobRepo>> TryCreateForReposAsync(
        Job job,
        JobRepository jobs,
        JobEventRepository jobEvents,
        string? titleOverride = null,
        string? descriptionOverride = null,
        CancellationToken ct = default)
    {
        var scope = AccessScope.Of(job);

        var snapshot = job.GetRepos();
        if (snapshot.Count == 0) return snapshot;

        // Which repos actually pushed? The worker tags multi-repo git events with `repo`.
        var events = await jobEvents.GetByJobIdAsync(scope, job.Id);
        var pushedByRepo = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        foreach (var evt in events.Where(e => e.EventType == "git.branch-pushed"))
        {
            try
            {
                var data = JsonSerializer.Deserialize<Dictionary<string, JsonElement>>(evt.Data ?? "{}");
                if (data is null) continue;
                var repoName = data.TryGetValue("repo", out var r) ? r.GetString() : null;
                var sha = data.TryGetValue("commitSha", out var c) ? c.GetString() : null;
                // Untagged events belong to the primary (first) repo.
                pushedByRepo[repoName ?? snapshot[0].Name] = sha ?? "";
            }
            catch { /* malformed event data — ignore */ }
        }

        var title = titleOverride ?? await ResolvePrTitleAsync(scope, job, tasks: null, handoffData: null, ct);
        var updated = new List<JobRepo>(snapshot);
        var changed = false;

        for (var i = 0; i < updated.Count; i++)
        {
            var repo = updated[i];
            if (!string.IsNullOrEmpty(repo.PrUrl)) continue;               // already has a PR
            if (!pushedByRepo.TryGetValue(repo.Name, out var sha)) continue; // no commits pushed

            var target = await _jobProjects.ResolveDefaultBranchAsync(scope, repo.Url, job.ProjectId, repo.CredentialName ?? job.CredentialName, ct);
            if (string.Equals(target.Branch, repo.Branch, StringComparison.OrdinalIgnoreCase))
            {
                _logger.LogWarning("Job {JobId} repo {Repo}: work branch is the default branch — skipping PR", job.Id, repo.Name);
                continue;
            }

            var credential = await _creds.ResolveCredentialAsync(repo.CredentialName ?? job.CredentialName, repo.Url, ct);
            if (credential is null)
            {
                _logger.LogWarning("Job {JobId} repo {Repo}: no credential — skipping PR", job.Id, repo.Name);
                continue;
            }

            // Transient view of the job scoped to this repo — PullRequestService only
            // reads RepoUrl / WorkBranch (source) / Branch (target).
            var scoped = new Job
            {
                Id = job.Id,
                RepoUrl = repo.Url,
                WorkBranch = repo.Branch,
                Branch = target.Branch,
                GitCommitSha = string.IsNullOrEmpty(sha) ? job.GitCommitSha : sha,
                Prompt = job.Prompt,
                ResultSummary = job.ResultSummary,
                PrDescription = job.PrDescription,
                CredentialName = repo.CredentialName ?? job.CredentialName,
                ProjectId = job.ProjectId,
                SessionKind = job.SessionKind,
            };

            try
            {
                var result = await _prService.CreatePullRequestAsync(scoped, credential, title, descriptionOverride, ct);
                updated[i] = repo with { PrUrl = result.Url };
                changed = true;

                await jobEvents.AppendAsync(scope, new JobEvent
                {
                    Id = Guid.NewGuid().ToString("N")[..12],
                    JobId = job.Id,
                    EventType = "pr.created",
                    Data = JsonSerializer.Serialize(new
                    {
                        type = "pr.created",
                        jobId = job.Id,
                        repo = repo.Name,
                        url = result.Url,
                        prId = result.PrId,
                        provider = result.Provider,
                        sourceBranch = repo.Branch,
                        targetBranch = target.Branch,
                    }),
                    CreatedAt = DateTime.UtcNow
                });

                if (string.IsNullOrEmpty(job.PrUrl))
                {
                    job.PrUrl = result.Url;
                    job.PrId = result.PrId;
                    job.PrProvider = result.Provider;
                    job.PrStatus = "open";
                    job.PrStatusCheckedAt = DateTime.UtcNow;
                }
                _logger.LogInformation("Created PR for job {JobId} repo {Repo}: {Url}", job.Id, repo.Name, result.Url);
            }
            catch (Exception ex)
            {
                _logger.LogError(ex, "PR creation failed for job {JobId} repo {Repo}", job.Id, repo.Name);
            }
        }

        if (changed)
        {
            job.SetRepos(updated);
            await jobs.UpdateAsync(scope, job);
        }
        return updated;
    }

    private static async Task<string> ResolvePrTitleAsync(
        AccessScope scope,
        Job job,
        TaskRepository? tasks,
        string? handoffData,
        CancellationToken ct)
    {
        string? taskTitle = null;
        if (tasks is not null && !string.IsNullOrEmpty(job.TaskId))
        {
            var task = await tasks.GetByIdAsync(scope, job.TaskId);
            taskTitle = task?.Title;
        }

        return JobLifecycle.ResolvePrTitle(job, handoffData, taskTitle);
    }
}
