using Orchestra.Shared.Data;
using Orchestra.Shared.Models;

namespace Orchestra.Shared.Services;

/// <summary>
/// Maps linked job outcomes to task status (when <see cref="Job.TaskId"/> is set).
/// </summary>
public static class TaskLifecycle
{
    private static readonly JobStatus[] ActiveJobStatuses =
    [
        JobStatus.Queued,
        JobStatus.Provisioning,
        JobStatus.Running,
        JobStatus.Paused,
        JobStatus.WaitingHuman,
    ];

    public static bool IsActiveJob(JobStatus status) =>
        ActiveJobStatuses.Contains(status);

    /// <summary>
    /// Task-linked jobs with pushed commits wait for PR merge before completing.
    /// </summary>
    public static bool UsesPrMergedGate(Job job) =>
        !string.IsNullOrEmpty(job.TaskId) && !string.IsNullOrEmpty(job.GitCommitSha);

    /// <summary>
    /// Task status after a linked job reaches a terminal state.
    /// </summary>
    public static Orchestra.Shared.Models.TaskStatus StatusAfterJobTerminal(
        JobStatus jobStatus,
        string taskMode,
        Job job)
    {
        return jobStatus switch
        {
            JobStatus.Completed when UsesPrMergedGate(job) => Orchestra.Shared.Models.TaskStatus.InReview,
            JobStatus.Completed => taskMode == "auto-continue"
                ? Orchestra.Shared.Models.TaskStatus.Completed
                : Orchestra.Shared.Models.TaskStatus.WaitingHuman,
            JobStatus.Failed => Orchestra.Shared.Models.TaskStatus.Failed,
            JobStatus.Cancelled => Orchestra.Shared.Models.TaskStatus.Ready,
            _ => Orchestra.Shared.Models.TaskStatus.Assigned,
        };
    }

    public static void ApplyJobResultToTask(AgentTask task, Job job)
    {
        if (!string.IsNullOrEmpty(job.ResultSummary))
            task.ResultSummary = job.ResultSummary;
        if (!string.IsNullOrEmpty(job.WorkBranch))
            task.GitBranch = job.WorkBranch;
        if (!string.IsNullOrEmpty(job.PrUrl))
        {
            task.ResultArtifacts = string.IsNullOrEmpty(task.ResultArtifacts)
                ? job.PrUrl
                : task.ResultArtifacts + "," + job.PrUrl;
        }

        if (job.Status is JobStatus.Completed or JobStatus.Failed or JobStatus.Cancelled)
        {
            if (task.Status != Orchestra.Shared.Models.TaskStatus.InReview)
                task.CompletedAt ??= job.CompletedAt ?? DateTime.UtcNow;
        }
    }

    public static async Task SyncFromJobAsync(TaskRepository tasks, Job job)
    {
        if (string.IsNullOrEmpty(job.TaskId)) return;

        var task = await tasks.GetByIdAsync(job.TaskId);
        if (task is null) return;

        if (job.Status is JobStatus.Completed or JobStatus.Failed or JobStatus.Cancelled)
        {
            task.Status = StatusAfterJobTerminal(job.Status, task.Mode, job);
            ApplyJobResultToTask(task, job);
            if (task.Status == Orchestra.Shared.Models.TaskStatus.InReview)
                task.CompletedAt = null;
            await tasks.UpdateAsync(task);

            if (task.Status == Orchestra.Shared.Models.TaskStatus.Completed)
                await UnlockDependentsAsync(tasks, task.Id);
        }
    }

    public static async Task OnPrCreatedAsync(TaskRepository tasks, Job job)
    {
        if (string.IsNullOrEmpty(job.TaskId)) return;

        var task = await tasks.GetByIdAsync(job.TaskId);
        if (task is null) return;

        ApplyJobResultToTask(task, job);
        if (task.Status is Orchestra.Shared.Models.TaskStatus.Assigned
            or Orchestra.Shared.Models.TaskStatus.WaitingHuman
            or Orchestra.Shared.Models.TaskStatus.InReview)
        {
            task.Status = Orchestra.Shared.Models.TaskStatus.InReview;
            task.CompletedAt = null;
        }

        await tasks.UpdateAsync(task);
    }

    public static async Task OnPrMergedAsync(TaskRepository tasks, Job job)
    {
        if (string.IsNullOrEmpty(job.TaskId)) return;

        var task = await tasks.GetByIdAsync(job.TaskId);
        if (task is null || task.Status == Orchestra.Shared.Models.TaskStatus.Completed)
            return;

        ApplyJobResultToTask(task, job);
        task.Status = Orchestra.Shared.Models.TaskStatus.Completed;
        task.CompletedAt = DateTime.UtcNow;
        await tasks.UpdateAsync(task);
        await UnlockDependentsAsync(tasks, task.Id);
    }

    public static async Task OnPrClosedAsync(TaskRepository tasks, Job job)
    {
        if (string.IsNullOrEmpty(job.TaskId)) return;

        var task = await tasks.GetByIdAsync(job.TaskId);
        if (task is null || task.Status is Orchestra.Shared.Models.TaskStatus.Completed
            or Orchestra.Shared.Models.TaskStatus.Failed)
            return;

        ApplyJobResultToTask(task, job);
        task.Status = Orchestra.Shared.Models.TaskStatus.Failed;
        task.ResultSummary = string.IsNullOrEmpty(task.ResultSummary)
            ? "Pull request closed without merge."
            : task.ResultSummary + " (PR closed without merge.)";
        task.CompletedAt = DateTime.UtcNow;
        await tasks.UpdateAsync(task);
    }

    public static async Task UnlockDependentsAsync(TaskRepository tasks, string completedTaskId)
    {
        var all = (await tasks.ListAsync()).ToList();
        foreach (var dependent in all.Where(t => t.Status == Orchestra.Shared.Models.TaskStatus.Pending))
        {
            if (!DependsOn(dependent, completedTaskId))
                continue;
            if (!await AllDependenciesMetAsync(tasks, dependent))
                continue;

            dependent.Status = dependent.Mode == "auto-continue"
                ? Orchestra.Shared.Models.TaskStatus.Ready
                : Orchestra.Shared.Models.TaskStatus.WaitingHuman;
            await tasks.UpdateAsync(dependent);
        }
    }

    private static bool DependsOn(AgentTask task, string upstreamId)
    {
        if (string.IsNullOrEmpty(task.DependencyIds)) return false;
        return task.DependencyIds
            .Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries)
            .Contains(upstreamId, StringComparer.OrdinalIgnoreCase);
    }

    private static async Task<bool> AllDependenciesMetAsync(TaskRepository tasks, AgentTask task)
    {
        if (string.IsNullOrEmpty(task.DependencyIds)) return true;

        var depIds = task.DependencyIds
            .Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries);
        if (depIds.Length == 0) return true;

        var rule = task.DependencyRule?.Equals("any", StringComparison.OrdinalIgnoreCase) == true
            ? "any"
            : "all";

        var completed = 0;
        foreach (var depId in depIds)
        {
            var dep = await tasks.GetByIdAsync(depId);
            if (dep is null) continue;
            if (dep.Status == Orchestra.Shared.Models.TaskStatus.Completed)
                completed++;
        }

        return rule == "any" ? completed > 0 : completed == depIds.Length;
    }
}
