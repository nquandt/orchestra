using System.Text;
using Orchestra.Shared.Models;

namespace Orchestra.Shared.Services;

public static class TaskJobService
{
    public static (bool Ok, string? Error) ValidateCanRun(AgentTask task, Job? activeJob)
    {
        if (task.Status is Orchestra.Shared.Models.TaskStatus.Completed
            or Orchestra.Shared.Models.TaskStatus.Cancelled)
            return (false, "Task is already finished.");

        if (activeJob is not null && TaskLifecycle.IsActiveJob(activeJob.Status))
            return (false, $"Task already has active job {activeJob.Id} (status={activeJob.Status}).");

        if (task.Status == Orchestra.Shared.Models.TaskStatus.WaitingHuman)
            return (false, "Approve the task on the board before running again.");

        if (task.Status == Orchestra.Shared.Models.TaskStatus.InReview)
            return (false, "Task is waiting for PR merge.");

        if (task.Status == Orchestra.Shared.Models.TaskStatus.Pending)
            return (false, "Task dependencies are not satisfied yet.");

        if (task.Status is Orchestra.Shared.Models.TaskStatus.Ready
            or Orchestra.Shared.Models.TaskStatus.Failed
            or Orchestra.Shared.Models.TaskStatus.Assigned)
            return (true, null);

        return (false, $"Task status {task.Status} is not runnable.");
    }

    public static Job CreateJobFromTask(AgentTask task, Project project)
    {
        return new Job
        {
            TaskId = task.Id,
            ProjectId = RootProject.Resolve(task.ProjectId),
            RepoUrl = project.RepoUrl,
            Branch = project.Branch,
            Prompt = BuildPrompt(task),
            Model = project.DefaultModel,
            Status = JobStatus.Queued,
        };
    }

    public static string BuildPrompt(AgentTask task)
    {
        var sb = new StringBuilder();
        if (!string.IsNullOrEmpty(task.RoleId))
            sb.AppendLine($"Role: {task.RoleId}");
        sb.AppendLine($"Task {task.Id}: {task.Title}");
        if (!string.IsNullOrEmpty(task.Description))
            sb.AppendLine().Append(task.Description);
        return sb.ToString().Trim();
    }
}
