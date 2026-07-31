using Orchestra.Data;
using Orchestra.Orchestration.Messaging;
using Orchestra.Domain.Models;

namespace Orchestra.Orchestration.Services;

/// <summary>
/// Publishes pr.status-check events for tasks waiting on a downstream PR (manual refresh trigger).
/// </summary>
public static class TaskPrRefreshService
{
    private static readonly string[] PrWaitStatuses =
    [
        TaskStatuses.InReview,
        TaskStatuses.Assigned,
    ];

    public static bool ShouldCheckPrForTask(AgentTask task, Job? job) =>
        TaskStatuses.IsAny(task.Status, PrWaitStatuses)
        && !string.IsNullOrEmpty(task.AssignedJobId)
        && job is not null
        && JobStatuses.Is(job.Status, JobStatuses.Completed)
        && (!string.IsNullOrEmpty(job.PrUrl) || job.PrId is not null)
        && job.PrStatus is not ("merged" or "closed");

    public static async Task<int> EnqueueStatusChecksAsync(
        IEnumerable<AgentTask> tasks,
        JobRepository jobs,
        JobEventPublisher publisher,
        string source = "manual-refresh")
    {
        if (!publisher.IsConfigured) return 0;

        var enqueued = 0;
        foreach (var task in tasks)
        {
            if (string.IsNullOrEmpty(task.AssignedJobId))
                continue;

            // Each task carries its own tenancy; its assigned job is in the same tenant.
            var job = await jobs.GetByIdAsync(AccessScope.Of(task), task.AssignedJobId);
            if (!ShouldCheckPrForTask(task, job))
                continue;

            await publisher.PublishAsync(job!.Id, "pr.status-check", new
            {
                source,
                taskId = task.Id,
                force = true,
            });
            enqueued++;
        }

        return enqueued;
    }

    public static async Task<bool> EnqueueStatusCheckForJobAsync(
        Job job,
        JobRepository jobs,
        JobEventPublisher publisher)
    {
        if (!publisher.IsConfigured) return false;
        if (!JobStatuses.Is(job.Status, JobStatuses.Completed)) return false;
        if (string.IsNullOrEmpty(job.PrUrl) && job.PrId is null) return false;
        if (job.PrStatus is "merged" or "closed") return false;

        await publisher.PublishAsync(job.Id, "pr.status-check", new
        {
            source = "job-refresh",
            force = true,
        });
        return true;
    }
}
