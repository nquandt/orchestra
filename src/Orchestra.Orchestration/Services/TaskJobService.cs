using System.Text;
using Orchestra.Domain.Models;

namespace Orchestra.Orchestration.Services;

public static class TaskJobService
{
    public static (bool Ok, string? Error) ValidateCanRun(AgentTask task, Job? activeJob)
    {
        if (TaskStatuses.IsAny(task.Status, TaskStatuses.Completed, TaskStatuses.Cancelled))
            return (false, "Task is already finished.");

        if (activeJob is not null && TaskLifecycle.IsActiveJob(activeJob.Status))
            return (false, $"Task already has active job {activeJob.Id} (status={activeJob.Status}).");

        if (TaskStatuses.Is(task.Status, TaskStatuses.WaitingHuman))
            return (false, "Approve the task on the board before running again.");

        if (TaskStatuses.Is(task.Status, TaskStatuses.InReview))
            return (false, "Task is waiting for PR merge.");

        if (TaskStatuses.Is(task.Status, TaskStatuses.Pending))
            return (false, "Task dependencies are not satisfied yet.");

        if (TaskStatuses.IsAny(task.Status, TaskStatuses.Ready, TaskStatuses.Failed, TaskStatuses.Assigned))
            return (true, null);

        return (false, $"Task status {task.Status} is not runnable.");
    }

    /// <summary>
    /// Build a job for a task. When the project has a linked repo (repo registry,
    /// spec/openspecs/projects-and-repos.md), the job snapshots the repo's URL,
    /// branch, and credential; otherwise falls back to the legacy project fields.
    /// </summary>
    public static Job CreateJobFromTask(AgentTask task, Project project, string? model = null, Repo? repo = null)
    {
        return new Job
        {
            TaskId = task.Id,
            ProjectId = RootProject.Resolve(task.ProjectId),
            RepoUrl = repo?.Url ?? project.RepoUrl,
            Branch = repo?.DefaultBranch ?? project.Branch,
            CredentialName = repo?.CredentialName,
            Prompt = BuildPrompt(task),
            Model = string.IsNullOrWhiteSpace(model) ? project.DefaultModel : model.Trim(),
            Status = JobStatuses.Queued,
        };
    }

    public static string BuildPrompt(AgentTask task)
    {
        var sb = new StringBuilder();
        var role = RoleRegistry.Resolve(task.RoleId);
        if (role is not null)
        {
            sb.AppendLine($"Role: {role.Name}");
            sb.AppendLine(role.SystemPrompt.Trim());
            sb.AppendLine();
        }
        else if (!string.IsNullOrEmpty(task.RoleId))
            sb.AppendLine($"Role: {task.RoleId}");
        sb.AppendLine($"Task {task.Id}: {task.Title}");
        if (!string.IsNullOrEmpty(task.Description))
            sb.AppendLine().Append(task.Description);
        return sb.ToString().Trim();
    }
}
