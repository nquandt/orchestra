using Orchestra.Shared.Data;
using Orchestra.Shared.Messaging;
using Orchestra.Shared.Models;

namespace Orchestra.Shared.Services;

/// <summary>
/// Publishes pr.status-check events for tasks waiting on a downstream PR (lazy refresh trigger).
/// </summary>
public static class TaskPrRefreshService
{
    private static readonly Models.TaskStatus[] PrWaitStatuses =
    [
        Models.TaskStatus.InReview,
        Models.TaskStatus.Assigned,
    ];

    public static bool ShouldCheckPrForTask(AgentTask task, Job? job) =>
        PrWaitStatuses.Contains(task.Status)
        && !string.IsNullOrEmpty(task.AssignedJobId)
        && job is not null
        && job.Status == JobStatus.Completed
        && (!string.IsNullOrEmpty(job.PrUrl) || job.PrId is not null)
        && job.PrStatus is not ("merged" or "closed");

    public static async Task EnqueueStatusChecksAsync(
        IEnumerable<AgentTask> tasks,
        JobRepository jobs,
        JobEventPublisher publisher)
    {
        if (!publisher.IsConfigured) return;

        foreach (var task in tasks)
        {
            if (string.IsNullOrEmpty(task.AssignedJobId))
                continue;

            var job = await jobs.GetByIdAsync(task.AssignedJobId);
            if (!ShouldCheckPrForTask(task, job))
                continue;

            await publisher.PublishAsync(job!.Id, "pr.status-check", new
            {
                source = "lazy-refresh",
                taskId = task.Id,
                force = true,
            });
        }
    }

    public static async Task<bool> EnqueueStatusCheckForJobAsync(
        Job job,
        JobRepository jobs,
        JobEventPublisher publisher)
    {
        if (!publisher.IsConfigured) return false;
        if (job.Status != JobStatus.Completed) return false;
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
