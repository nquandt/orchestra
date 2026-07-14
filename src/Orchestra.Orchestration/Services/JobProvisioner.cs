using Microsoft.Extensions.Logging;
using Orchestra.Data;
using Orchestra.Domain.Models;

namespace Orchestra.Orchestration.Services;

/// <summary>
/// Provisions a sandbox for a queued job and drives it to Running (or Failed).
/// Scoped service shared by the API (fire-and-forget via JobProvisioningService)
/// and the Processor scheduler (awaited inline from the task.schedule handler).
/// </summary>
public class JobProvisioner
{
    private readonly JobRepository _jobs;
    private readonly JobEventRepository _events;
    private readonly TaskRepository _tasks;
    private readonly JobProjectService _jobProjects;
    private readonly CredentialService _creds;
    private readonly ISandboxService _sandbox;
    private readonly ILogger<JobProvisioner> _logger;

    public JobProvisioner(
        JobRepository jobs,
        JobEventRepository events,
        TaskRepository tasks,
        JobProjectService jobProjects,
        CredentialService creds,
        ISandboxService sandbox,
        ILogger<JobProvisioner> logger)
    {
        _jobs = jobs;
        _events = events;
        _tasks = tasks;
        _jobProjects = jobProjects;
        _creds = creds;
        _sandbox = sandbox;
        _logger = logger;
    }

    public async Task ProvisionAsync(string jobId, CancellationToken ct = default)
    {
        var job = await _jobs.GetByIdAsync(jobId);
        if (job is null) return;

        try
        {
            job.Status = JobStatuses.Provisioning;
            await _jobs.UpdateAsync(job);

            // Repo-less sessions have no repo/branch — nothing to resolve or clone.
            if (!string.IsNullOrWhiteSpace(job.RepoUrl) && RepoBranchResolver.IsDefaultBranch(job.Branch))
                await _jobProjects.ResolveJobBranchAsync(job, job.Branch);

            var gitCredential = await _creds.ResolveCredentialAsync(job.CredentialName, job.RepoUrl);
            if (gitCredential is null)
                _logger.LogWarning("Job {JobId}: no git credential resolved for {Repo}", job.Id, job.RepoUrl);

            var info = await _sandbox.ProvisionAsync(job, gitCredential);

            job.ContainerId = info.ContainerId;
            job.ContainerHost = info.Host;
            job.ContainerPort = info.Port;

            await _events.AppendAsync(new JobEvent
            {
                Id = Guid.NewGuid().ToString("N")[..12],
                JobId = job.Id,
                EventType = "sandbox.created",
                Data = System.Text.Json.JsonSerializer.Serialize(new { jobId = job.Id, sandboxId = info.ContainerId, taskId = job.TaskId }),
                CreatedAt = DateTime.UtcNow,
            });

            await Task.Delay(5000, ct);

            job.Status = JobStatuses.Running;
            job.StartedAt = DateTime.UtcNow;
            await _jobs.UpdateAsync(job);

            await _events.AppendAsync(new JobEvent
            {
                Id = Guid.NewGuid().ToString("N")[..12],
                JobId = job.Id,
                EventType = "job.running",
                Data = System.Text.Json.JsonSerializer.Serialize(new { jobId = job.Id, sandboxId = info.ContainerId, taskId = job.TaskId }),
                CreatedAt = DateTime.UtcNow,
            });

            _logger.LogInformation("Job {JobId} sandbox provisioned: {SandboxId}", job.Id, info.ContainerId);
        }
        catch (Exception ex)
        {
            _logger.LogError(ex, "Failed to provision job {JobId}", job.Id);
            job.Status = JobStatuses.Failed;
            job.ErrorMessage = ex.Message;
            job.CompletedAt = DateTime.UtcNow;
            await _jobs.UpdateAsync(job);
            await TaskLifecycle.SyncFromJobAsync(_tasks, job);
        }
    }
}
