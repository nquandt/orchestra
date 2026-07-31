using System.Text;
using System.Text.Json;
using Microsoft.Extensions.Logging;
using Orchestra.Data;
using Orchestra.Domain.Models;

namespace Orchestra.Orchestration.Services;

/// <summary>
/// Failure → task feedback loop: pure rules for creating a follow-up task when a
/// task-linked job fails (worker error/exit) or its PR is closed without merge.
/// Follow-ups are wait-for-human + Ready so they land on the board for triage —
/// the scheduler never auto-runs them (SchedulerPolicy mode gate).
/// </summary>
public static class FailureFollowUp
{
    public static bool ShouldCreate(AgentTask task, Job job, IEnumerable<AgentTask> existingChildren)
    {
        if (string.IsNullOrEmpty(job.TaskId)) return false;
        if (!TaskStatuses.Is(task.Status, TaskStatuses.Failed)) return false;

        // One open failure follow-up per task — no piles of duplicates on redelivery
        // or repeated failures.
        return !existingChildren.Any(c =>
            c.ActorType == ActorTypes.System
            && c.ActorId == SystemActors.FailureLoop
            && !TaskStatuses.IsAny(c.Status, TaskStatuses.Completed, TaskStatuses.Failed, TaskStatuses.Cancelled));
    }

    public static AgentTask Build(AgentTask task, Job job)
    {
        var sb = new StringBuilder();
        sb.AppendLine($"Follow up on failed task {task.Id}: {task.Title}");
        sb.AppendLine();
        sb.AppendLine("The previous attempt failed:");
        sb.AppendLine($"- Job: {job.Id} (status {job.Status})");
        if (!string.IsNullOrEmpty(job.ErrorMessage))
            sb.AppendLine($"- Error: {job.ErrorMessage}");
        if (!string.IsNullOrEmpty(job.ResultSummary))
            sb.AppendLine($"- Result summary: {job.ResultSummary}");
        if (!string.IsNullOrEmpty(job.WorkBranch))
            sb.AppendLine($"- Branch: {job.WorkBranch}");
        if (!string.IsNullOrEmpty(job.PrUrl))
            sb.AppendLine($"- PR: {job.PrUrl} ({job.PrStatus ?? "unknown"})");
        sb.AppendLine();
        sb.AppendLine("Original task description:");
        sb.AppendLine(task.Description);
        sb.AppendLine();
        sb.AppendLine($"Investigate the failure, fix the underlying problem, and complete the original goal. Full event log: orca job events {job.Id}.");

        return new AgentTask
        {
            TeamId = task.TeamId,
            ProjectId = task.ProjectId,
            ParentId = task.Id,
            Title = $"Fix failed: {task.Title}",
            Description = sb.ToString().Trim(),
            Status = TaskStatuses.Ready,
            Priority = task.Priority,
            RoleId = task.RoleId,
            Mode = "wait-for-human",
            ActorType = ActorTypes.System,
            ActorId = SystemActors.FailureLoop,
            Origin = Origins.Processor,
            CreatedBy = "system:failure-loop",
        };
    }
}

/// <summary>Creates failure follow-up tasks (stateless; repositories passed per call).</summary>
public class FailureFollowUpService
{
    private readonly ILogger<FailureFollowUpService> _logger;

    public FailureFollowUpService(ILogger<FailureFollowUpService> logger) => _logger = logger;

    /// <summary>
    /// Creates a follow-up task for <paramref name="job"/>'s failed task if the rules
    /// allow. Call after the task status has been synced from the job. Returns the
    /// created task, or null.
    /// </summary>
    public async Task<AgentTask?> MaybeCreateAsync(
        Job job, TaskRepository tasks, JobEventRepository events)
    {
        if (string.IsNullOrEmpty(job.TaskId)) return null;

        // The job was loaded through a scope; its task and their children share its tenant.
        var scope = AccessScope.Of(job);

        var task = await tasks.GetByIdAsync(scope, job.TaskId);
        if (task is null) return null;

        var children = await tasks.GetChildrenAsync(scope, task.Id);
        if (!FailureFollowUp.ShouldCreate(task, job, children)) return null;

        var followUp = FailureFollowUp.Build(task, job);
        await tasks.CreateAsync(scope, followUp);

        await events.AppendAsync(scope, new JobEvent
        {
            Id = Guid.NewGuid().ToString("N")[..12],
            JobId = job.Id,
            EventType = "task.follow-up-created",
            Data = JsonSerializer.Serialize(new
            {
                jobId = job.Id,
                taskId = task.Id,
                followUpTaskId = followUp.Id,
                reason = "job-failed",
            }),
            CreatedAt = DateTime.UtcNow,
        });

        _logger.LogInformation(
            "Failure follow-up {FollowUpId} created for task {TaskId} (job {JobId})",
            followUp.Id, task.Id, job.Id);
        return followUp;
    }
}
