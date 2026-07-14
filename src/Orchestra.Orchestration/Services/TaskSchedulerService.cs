using System.Text.Json;
using Microsoft.Extensions.Logging;
using Orchestra.Data;
using Orchestra.Domain.Models;

namespace Orchestra.Orchestration.Services;

/// <summary>
/// Event-driven scheduler: turns a Ready task into a provisioned job, enforcing
/// concurrency caps at provision time. Invoked by the Processor's task.schedule
/// handler; there is deliberately no polling loop so the Processor can scale to zero.
/// </summary>
public class TaskSchedulerService
{
    public record ScheduleResult(ScheduleDecision Decision, string? Detail = null, string? JobId = null);

    private readonly TaskRepository _tasks;
    private readonly ProjectRepository _projects;
    private readonly RepoRepository _repos;
    private readonly JobRepository _jobs;
    private readonly JobEventRepository _events;
    private readonly JobProjectService _jobProjects;
    private readonly JobProvisioner _provisioner;
    private readonly SchedulerOptions _options;
    private readonly ILogger<TaskSchedulerService> _logger;

    public TaskSchedulerService(
        TaskRepository tasks,
        ProjectRepository projects,
        RepoRepository repos,
        JobRepository jobs,
        JobEventRepository events,
        JobProjectService jobProjects,
        JobProvisioner provisioner,
        SchedulerOptions options,
        ILogger<TaskSchedulerService> logger)
    {
        _tasks = tasks;
        _projects = projects;
        _repos = repos;
        _jobs = jobs;
        _events = events;
        _jobProjects = jobProjects;
        _provisioner = provisioner;
        _options = options;
        _logger = logger;
    }

    public async Task<ScheduleResult> TryScheduleAsync(string taskId, bool approved, CancellationToken ct = default)
    {
        var task = await _tasks.GetByIdAsync(taskId);
        if (task is null)
            return new(ScheduleDecision.Skip, $"Task {taskId} not found.");

        var activeJob = await _jobs.GetActiveByTaskIdAsync(taskId);
        var globalActive = await _jobs.CountActiveAsync();
        var projectActive = await _jobs.CountActiveAsync(task.ProjectId);

        var decision = SchedulerPolicy.Decide(
            task, approved, activeJob is not null, globalActive, projectActive, _options);

        if (decision == ScheduleDecision.Skip)
        {
            _logger.LogInformation(
                "Scheduler skip task {TaskId}: status={Status} mode={Mode} activeJob={ActiveJob}",
                taskId, task.Status, task.Mode, activeJob?.Id ?? "(none)");
            return new(decision, "Task not eligible for auto-scheduling.");
        }

        if (decision == ScheduleDecision.Defer)
        {
            var reason = globalActive >= _options.GlobalMaxConcurrentJobs ? "global-cap" : "project-cap";
            _logger.LogInformation(
                "Scheduler defer task {TaskId}: {Reason} (global={Global}/{GlobalMax} project={Project}/{ProjectMax})",
                taskId, reason, globalActive, _options.GlobalMaxConcurrentJobs,
                projectActive, _options.ProjectMaxConcurrentJobs);
            return new(decision, reason);
        }

        var project = await _projects.GetByIdAsync(task.ProjectId);
        if (project is null)
            return new(ScheduleDecision.Skip, $"Project {task.ProjectId} not found.");

        // Repo registry read-through: jobs take the first repo in the project's set
        // until multi-repo jobs land (spec/openspecs/projects-and-repos.md Phase C).
        var repo = (await _repos.GetForProjectAsync(project.Id)).FirstOrDefault();
        var job = TaskJobService.CreateJobFromTask(task, project, repo: repo);
        await _jobs.CreateAsync(job);
        await _jobProjects.EnsureProjectForJobAsync(job);

        task.Status = TaskStatuses.Assigned;
        task.AssignedJobId = job.Id;
        task.StartedAt ??= DateTime.UtcNow;
        task.CompletedAt = null;
        await _tasks.UpdateAsync(task);

        await _events.AppendAsync(new JobEvent
        {
            Id = Guid.NewGuid().ToString("N")[..12],
            JobId = job.Id,
            EventType = "job.created",
            Data = JsonSerializer.Serialize(new
            {
                jobId = job.Id,
                taskId = task.Id,
                repoUrl = job.RepoUrl,
                scheduledBy = approved ? "scheduler:approved" : "scheduler:auto",
            }),
            CreatedAt = DateTime.UtcNow,
        });

        _logger.LogInformation("Scheduler assigned task {TaskId} → job {JobId}", taskId, job.Id);

        // Provision failures inside mark the job Failed and sync the task.
        await _provisioner.ProvisionAsync(job.Id, ct);

        return new(ScheduleDecision.Schedule, JobId: job.Id);
    }
}
