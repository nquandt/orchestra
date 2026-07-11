using Orchestra.Data;
using Orchestra.Domain.Models;
using Orchestra.Orchestration.Messaging;

namespace Orchestra.Orchestration.Services;

/// <summary>
/// Maps linked job outcomes to task status (when <see cref="Job.TaskId"/> is set).
/// </summary>
public static class TaskLifecycle
{
    public static bool IsActiveJob(string status) =>
        JobStatuses.Active.Any(s => JobStatuses.Is(status, s));

    /// <summary>
    /// Task-linked jobs with pushed commits wait for PR merge before completing.
    /// </summary>
    public static bool UsesPrMergedGate(Job job) =>
        !string.IsNullOrEmpty(job.TaskId) && !string.IsNullOrEmpty(job.GitCommitSha);

    /// <summary>
    /// Task status after a linked job reaches a terminal state.
    /// </summary>
    public static string StatusAfterJobTerminal(string jobStatus, string taskMode, Job job)
    {
        jobStatus = JobStatuses.Normalize(jobStatus);
        return jobStatus switch
        {
            JobStatuses.Completed when UsesPrMergedGate(job) => TaskStatuses.InReview,
            JobStatuses.Completed => taskMode == "auto-continue"
                ? TaskStatuses.Completed
                : TaskStatuses.WaitingHuman,
            JobStatuses.Failed => TaskStatuses.Failed,
            JobStatuses.Cancelled => TaskStatuses.Ready,
            _ => TaskStatuses.Assigned,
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

        if (JobStatuses.IsAny(job.Status, JobStatuses.Completed, JobStatuses.Failed, JobStatuses.Cancelled))
        {
            if (!TaskStatuses.Is(task.Status, TaskStatuses.InReview))
                task.CompletedAt ??= job.CompletedAt ?? DateTime.UtcNow;
        }
    }

    public static async Task SyncFromJobAsync(TaskRepository tasks, Job job, JobEventPublisher? publisher = null)
    {
        if (string.IsNullOrEmpty(job.TaskId)) return;

        var task = await tasks.GetByIdAsync(job.TaskId);
        if (task is null) return;

        if (JobStatuses.IsAny(job.Status, JobStatuses.Completed, JobStatuses.Failed, JobStatuses.Cancelled))
        {
            task.Status = StatusAfterJobTerminal(job.Status, task.Mode, job);
            ApplyJobResultToTask(task, job);
            if (TaskStatuses.Is(task.Status, TaskStatuses.InReview))
                task.CompletedAt = null;
            await tasks.UpdateAsync(task);

            if (TaskStatuses.Is(task.Status, TaskStatuses.Completed))
                await UnlockDependentsAsync(tasks, task.Id, publisher);
        }
    }

    public static async Task OnPrCreatedAsync(TaskRepository tasks, Job job)
    {
        if (string.IsNullOrEmpty(job.TaskId)) return;

        var task = await tasks.GetByIdAsync(job.TaskId);
        if (task is null) return;

        ApplyJobResultToTask(task, job);
        if (TaskStatuses.IsAny(task.Status, TaskStatuses.Assigned, TaskStatuses.WaitingHuman, TaskStatuses.InReview))
        {
            task.Status = TaskStatuses.InReview;
            task.CompletedAt = null;
        }

        await tasks.UpdateAsync(task);
    }

    public static async Task OnPrMergedAsync(TaskRepository tasks, Job job, JobEventPublisher? publisher = null)
    {
        if (string.IsNullOrEmpty(job.TaskId)) return;

        var task = await tasks.GetByIdAsync(job.TaskId);
        if (task is null || TaskStatuses.Is(task.Status, TaskStatuses.Completed))
            return;

        ApplyJobResultToTask(task, job);
        task.Status = TaskStatuses.Completed;
        task.CompletedAt = DateTime.UtcNow;
        await tasks.UpdateAsync(task);
        await UnlockDependentsAsync(tasks, task.Id, publisher);
    }

    public static async Task OnPrClosedAsync(TaskRepository tasks, Job job)
    {
        if (string.IsNullOrEmpty(job.TaskId)) return;

        var task = await tasks.GetByIdAsync(job.TaskId);
        if (task is null || TaskStatuses.IsAny(task.Status, TaskStatuses.Completed, TaskStatuses.Failed))
            return;

        ApplyJobResultToTask(task, job);
        task.Status = TaskStatuses.Failed;
        task.ResultSummary = string.IsNullOrEmpty(task.ResultSummary)
            ? "Pull request closed without merge."
            : task.ResultSummary + " (PR closed without merge.)";
        task.CompletedAt = DateTime.UtcNow;
        await tasks.UpdateAsync(task);
    }

    public static async Task UnlockDependentsAsync(
        TaskRepository tasks, string completedTaskId, JobEventPublisher? publisher = null)
    {
        var all = (await tasks.ListAsync()).ToList();
        foreach (var dependent in all.Where(t => TaskStatuses.Is(t.Status, TaskStatuses.Pending)))
        {
            if (!DependsOn(dependent, completedTaskId))
                continue;
            if (!await AllDependenciesMetAsync(tasks, dependent))
                continue;

            dependent.Status = dependent.Mode == "auto-continue"
                ? TaskStatuses.Ready
                : TaskStatuses.WaitingHuman;
            await tasks.UpdateAsync(dependent);

            if (TaskStatuses.Is(dependent.Status, TaskStatuses.Ready) && publisher?.IsConfigured == true)
                await publisher.PublishTaskScheduleAsync(dependent.Id, "dependencies-met");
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
            if (TaskStatuses.Is(dep.Status, TaskStatuses.Completed))
                completed++;
        }

        return rule == "any" ? completed > 0 : completed == depIds.Length;
    }
}
