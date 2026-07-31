using System.Text.Json;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Logging;
using Orchestra.Data;
using Orchestra.Orchestration.Messaging;
using Orchestra.Domain.Models;

namespace Orchestra.Orchestration.Services;

/// <summary>
/// Handles PR lifecycle events in the Processor (and after inline PR creation).
/// </summary>
public class PrEventHandler
{
    private readonly PullRequestService _prService;
    private readonly CredentialService _creds;
    private readonly JobEventPublisher _publisher;
    private readonly FailureFollowUpService _failureFollowUps;
    private readonly ReviewFollowUpService _reviewFollowUps;
    private readonly ISystemScopeFactory _scopes;
    private readonly IConfiguration _config;
    private readonly ILogger<PrEventHandler> _logger;

    public PrEventHandler(
        PullRequestService prService,
        CredentialService creds,
        JobEventPublisher publisher,
        FailureFollowUpService failureFollowUps,
        ReviewFollowUpService reviewFollowUps,
        ISystemScopeFactory scopes,
        IConfiguration config,
        ILogger<PrEventHandler> logger)
    {
        _prService = prService;
        _creds = creds;
        _publisher = publisher;
        _failureFollowUps = failureFollowUps;
        _reviewFollowUps = reviewFollowUps;
        _scopes = scopes;
        _config = config;
        _logger = logger;
    }

    public TimeSpan StatusCheckTtl =>
        TimeSpan.FromMinutes(_config.GetValue("Orchestra:PrStatusCheckTtlMinutes", 5));

    public async Task OnPrCreatedAsync(
        Job job,
        PullRequestResult result,
        JobRepository jobs,
        TaskRepository tasks,
        JobEventRepository events,
        CancellationToken ct = default)
    {
        var scope = AccessScope.Of(job);

        job.PrUrl = result.Url;
        job.PrId = result.PrId;
        job.PrProvider = result.Provider;
        job.PrStatus = "open";
        job.PrStatusCheckedAt = DateTime.UtcNow;
        await jobs.UpdateAsync(scope, job);

        if (!string.IsNullOrEmpty(job.TaskId))
        {
            await TaskLifecycle.OnPrCreatedAsync(tasks, job);
            await _reviewFollowUps.MaybeCreateAsync(job, tasks, events);
        }

        await _publisher.PublishAsync(job.Id, "pr.status-check", new
        {
            source = "pr.created",
            taskId = job.TaskId,
            force = true,
        }, ct);
    }

    public async Task HandleStatusCheckAsync(
        string jobId,
        string? eventData,
        JobRepository jobs,
        TaskRepository tasks,
        JobEventRepository events,
        CancellationToken ct = default)
    {
        // A Service Bus message carries only an id, so the tenant must be resolved before the read.
        var scope = await _scopes.ForJobAsync(jobId);
        if (scope is null)
        {
            _logger.LogWarning("pr.status-check: job {JobId} not found", jobId);
            return;
        }

        var job = await jobs.GetByIdAsync(scope, jobId);
        if (job is null)
        {
            _logger.LogWarning("pr.status-check: job {JobId} not found", jobId);
            return;
        }

        if (!PrIdentity.HydrateFromUrl(job))
        {
            _logger.LogDebug("pr.status-check: job {JobId} has no PrId — skipping", jobId);
            return;
        }

        await jobs.UpdateAsync(scope, job);

        if (job.PrStatus is "merged" or "closed")
            return;

        var force = ParseForce(eventData);
        if (!force && job.PrStatusCheckedAt is not null
            && DateTime.UtcNow - job.PrStatusCheckedAt.Value < StatusCheckTtl)
        {
            _logger.LogDebug("pr.status-check: job {JobId} throttled", jobId);
            return;
        }

        var credential = await _creds.ResolveCredentialAsync(job.CredentialName, job.RepoUrl, ct);
        if (credential is null)
        {
            _logger.LogWarning("pr.status-check: no credential for job {JobId}", jobId);
            return;
        }

        PullRequestStatus status;
        try
        {
            status = await _prService.GetPullRequestStatusAsync(job, credential, ct);
        }
        catch (Exception ex)
        {
            _logger.LogWarning(ex, "pr.status-check failed for job {JobId}", jobId);
            return;
        }

        var previous = job.PrStatus;
        job.PrStatus = status.State;
        job.PrStatusCheckedAt = DateTime.UtcNow;
        await jobs.UpdateAsync(scope, job);

        if (status.State == previous)
        {
            await AppendEventAsync(events, scope, job.Id, "pr.status-checked", new
            {
                jobId = job.Id,
                prId = job.PrId,
                prStatus = status.State,
            });
            return;
        }

        if (status.State == "merged")
            await OnPrMergedAsync(job, jobs, tasks, events, ct);
        else if (status.State == "closed")
            await OnPrClosedAsync(job, jobs, tasks, events, ct);
        else
        {
            await AppendEventAsync(events, scope, job.Id, "pr.status-checked", new
            {
                jobId = job.Id,
                prId = job.PrId,
                prStatus = status.State,
            });
        }
    }

    public async Task OnPrMergedAsync(
        Job job,
        JobRepository jobs,
        TaskRepository tasks,
        JobEventRepository events,
        CancellationToken ct = default)
    {
        var scope = AccessScope.Of(job);

        job.PrStatus = "merged";
        job.PrStatusCheckedAt = DateTime.UtcNow;
        await jobs.UpdateAsync(scope, job);
        await AppendEventAsync(events, scope, job.Id, "pr.merged", new
        {
            jobId = job.Id,
            taskId = job.TaskId,
            prId = job.PrId,
            prUrl = job.PrUrl,
        });

        if (!string.IsNullOrEmpty(job.TaskId))
            await TaskLifecycle.OnPrMergedAsync(tasks, job, _publisher);

        _logger.LogInformation("PR merged for job {JobId} (task {TaskId})", job.Id, job.TaskId);
    }

    public async Task OnPrClosedAsync(
        Job job,
        JobRepository jobs,
        TaskRepository tasks,
        JobEventRepository events,
        CancellationToken ct = default)
    {
        var scope = AccessScope.Of(job);

        job.PrStatus = "closed";
        job.PrStatusCheckedAt = DateTime.UtcNow;
        await jobs.UpdateAsync(scope, job);
        await AppendEventAsync(events, scope, job.Id, "pr.closed", new
        {
            jobId = job.Id,
            taskId = job.TaskId,
            prId = job.PrId,
            prUrl = job.PrUrl,
        });

        if (!string.IsNullOrEmpty(job.TaskId))
        {
            await TaskLifecycle.OnPrClosedAsync(tasks, job);
            await _failureFollowUps.MaybeCreateAsync(job, tasks, events);
        }

        _logger.LogInformation("PR closed without merge for job {JobId} (task {TaskId})", job.Id, job.TaskId);
    }

    private static bool ParseForce(string? eventData)
    {
        if (string.IsNullOrEmpty(eventData)) return false;
        try
        {
            using var doc = JsonDocument.Parse(eventData);
            return doc.RootElement.TryGetProperty("force", out var f) && f.GetBoolean();
        }
        catch
        {
            return false;
        }
    }

    private static async Task AppendEventAsync(JobEventRepository events, AccessScope scope, string jobId, string eventType, object data)
    {
        await events.AppendAsync(scope, new JobEvent
        {
            Id = Guid.NewGuid().ToString("N")[..12],
            JobId = jobId,
            EventType = eventType,
            Data = JsonSerializer.Serialize(data),
            CreatedAt = DateTime.UtcNow,
        });
    }
}
