using Orchestra.Shared.Data;
using Orchestra.Shared.Models;
using Orchestra.Shared.Services;

namespace Orchestra.Api.Services;

/// <summary>
/// Background sandbox provisioning for queued jobs (ad-hoc or task-linked).
/// </summary>
public class JobProvisioningService
{
    private readonly IServiceScopeFactory _scopeFactory;
    private readonly ILogger<JobProvisioningService> _logger;

    public JobProvisioningService(IServiceScopeFactory scopeFactory, ILogger<JobProvisioningService> logger)
    {
        _scopeFactory = scopeFactory;
        _logger = logger;
    }

    public void StartProvisioning(string jobId)
    {
        _ = Task.Run(() => ProvisionAsync(jobId));
    }

    private async Task ProvisionAsync(string jobId)
    {
        using var scope = _scopeFactory.CreateScope();
        var jobs = scope.ServiceProvider.GetRequiredService<JobRepository>();
        var job = await jobs.GetByIdAsync(jobId);
        if (job is null) return;

        try
        {
            job.Status = JobStatuses.Provisioning;
            await jobs.UpdateAsync(job);

            var jobProjects = scope.ServiceProvider.GetRequiredService<JobProjectService>();
            if (RepoBranchResolver.IsDefaultBranch(job.Branch))
                await jobProjects.ResolveJobBranchAsync(job, job.Branch);

            var creds = scope.ServiceProvider.GetRequiredService<CredentialService>();
            var gitCredential = await creds.ResolveCredentialAsync(job.CredentialName, job.RepoUrl);
            if (gitCredential is null)
                _logger.LogWarning("Job {JobId}: no git credential resolved for {Repo}", job.Id, job.RepoUrl);

            var sandbox = scope.ServiceProvider.GetRequiredService<ISandboxService>();
            var info = await sandbox.ProvisionAsync(job, gitCredential);

            job.ContainerId = info.ContainerId;
            job.ContainerHost = info.Host;
            job.ContainerPort = info.Port;

            var events = scope.ServiceProvider.GetRequiredService<JobEventRepository>();
            await events.AppendAsync(new JobEvent
            {
                Id = Guid.NewGuid().ToString("N")[..12],
                JobId = job.Id,
                EventType = "sandbox.created",
                Data = System.Text.Json.JsonSerializer.Serialize(new { jobId = job.Id, sandboxId = info.ContainerId, taskId = job.TaskId }),
                CreatedAt = DateTime.UtcNow,
            });

            await Task.Delay(5000);

            job.Status = JobStatuses.Running;
            job.StartedAt = DateTime.UtcNow;
            await jobs.UpdateAsync(job);

            await events.AppendAsync(new JobEvent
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
            await jobs.UpdateAsync(job);
            await TaskLifecycle.SyncFromJobAsync(
                scope.ServiceProvider.GetRequiredService<TaskRepository>(), job);
        }
    }
}
