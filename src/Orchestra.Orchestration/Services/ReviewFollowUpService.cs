using System.Text;
using System.Text.Json;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Logging;
using Orchestra.Data;
using Orchestra.Domain.Models;
using Orchestra.Orchestration.Messaging;

namespace Orchestra.Orchestration.Services;

/// <summary>
/// PR → review feedback loop (spec/roles.md Engineer + Reviewer slice): pure rules for
/// creating a Reviewer-role task when a task-linked job opens a pull request.
/// Review tasks are auto-continue + Ready so the scheduler runs them without a human gate —
/// the human still merges; they just see the PR with an agent review already on it.
/// </summary>
public static class ReviewFollowUp
{
    public static bool ShouldCreate(AgentTask task, Job job, IEnumerable<AgentTask> existingChildren)
    {
        if (string.IsNullOrEmpty(job.TaskId)) return false;
        if (job.PrId is null || string.IsNullOrEmpty(job.PrUrl)) return false;

        // Never review a review: reviewer-role tasks and loop-created tasks don't fan out again.
        if (RoleRegistry.ReviewerId.Equals(task.RoleId?.Trim(), StringComparison.OrdinalIgnoreCase)) return false;
        if (task.ActorType == ActorTypes.System && task.ActorId == SystemActors.ReviewLoop) return false;

        // One open review task per engineer task — no duplicates on event redelivery.
        return !existingChildren.Any(c =>
            c.ActorType == ActorTypes.System
            && c.ActorId == SystemActors.ReviewLoop
            && !TaskStatuses.IsAny(c.Status, TaskStatuses.Completed, TaskStatuses.Failed, TaskStatuses.Cancelled));
    }

    public static AgentTask Build(AgentTask task, Job job)
    {
        var sb = new StringBuilder();
        sb.AppendLine($"Review the pull request for task {task.Id}: {task.Title}");
        sb.AppendLine();
        sb.AppendLine($"- PR: {job.PrUrl}");
        sb.AppendLine($"- Engineer job: {job.Id}");
        if (!string.IsNullOrEmpty(job.WorkBranch))
            sb.AppendLine($"- Work branch: {job.WorkBranch}");
        sb.AppendLine($"- Target branch: {job.Branch}");
        sb.AppendLine();
        sb.AppendLine("Original task description:");
        sb.AppendLine(task.Description);
        sb.AppendLine();
        sb.AppendLine(
            $"Fetch the work branch, review the diff against the target branch, then post your review " +
            $"with `orca job pr-comment {job.Id} --body-file <file>` and leave a one-line verdict via `orca task note`.");

        return new AgentTask
        {
            TeamId = task.TeamId,
            ProjectId = task.ProjectId,
            ParentId = task.Id,
            Title = $"Review PR: {task.Title}",
            Description = sb.ToString().Trim(),
            Status = TaskStatuses.Ready,
            Priority = task.Priority,
            RoleId = RoleRegistry.ReviewerId,
            Mode = "auto-continue",
            ActorType = ActorTypes.System,
            ActorId = SystemActors.ReviewLoop,
            Origin = Origins.Processor,
            CreatedBy = "system:review-loop",
        };
    }
}

/// <summary>Creates review tasks when task-linked jobs open PRs (stateless; repositories passed per call).</summary>
public class ReviewFollowUpService
{
    private readonly JobEventPublisher _publisher;
    private readonly IConfiguration _config;
    private readonly ILogger<ReviewFollowUpService> _logger;

    public ReviewFollowUpService(
        JobEventPublisher publisher,
        IConfiguration config,
        ILogger<ReviewFollowUpService> logger)
    {
        _publisher = publisher;
        _config = config;
        _logger = logger;
    }

    public bool IsEnabled() => _config.GetValue("Orchestra:ReviewOnPrCreated", true);

    /// <summary>
    /// Creates a Reviewer-role task for <paramref name="job"/>'s PR if the rules allow.
    /// Call after pr.created has been applied to the job/task. Returns the created task, or null.
    /// </summary>
    public async Task<AgentTask?> MaybeCreateAsync(
        Job job, TaskRepository tasks, JobEventRepository events)
    {
        if (!IsEnabled()) return null;
        if (string.IsNullOrEmpty(job.TaskId)) return null;

        // The job was loaded through a scope; its task and their children share its tenant.
        var scope = AccessScope.Of(job);

        var task = await tasks.GetByIdAsync(scope, job.TaskId);
        if (task is null) return null;

        var children = await tasks.GetChildrenAsync(scope, task.Id);
        if (!ReviewFollowUp.ShouldCreate(task, job, children)) return null;

        var review = ReviewFollowUp.Build(task, job);
        await tasks.CreateAsync(scope, review);

        await events.AppendAsync(scope, new JobEvent
        {
            Id = Guid.NewGuid().ToString("N")[..12],
            JobId = job.Id,
            EventType = "task.review-created",
            Data = JsonSerializer.Serialize(new
            {
                jobId = job.Id,
                taskId = task.Id,
                reviewTaskId = review.Id,
                prUrl = job.PrUrl,
            }),
            CreatedAt = DateTime.UtcNow,
        });

        if (_publisher.IsConfigured)
            await _publisher.PublishTaskScheduleAsync(review.Id, "review-created");

        _logger.LogInformation(
            "Review task {ReviewTaskId} created for task {TaskId} (job {JobId}, PR {PrUrl})",
            review.Id, task.Id, job.Id, job.PrUrl);
        return review;
    }
}
