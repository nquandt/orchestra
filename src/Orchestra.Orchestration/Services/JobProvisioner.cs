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
    private readonly JobTokenService _jobTokens;
    private readonly JobCapabilityResolver _capabilities;
    private readonly ISystemScopeFactory _scopes;
    private readonly ILogger<JobProvisioner> _logger;

    public JobProvisioner(
        JobRepository jobs,
        JobEventRepository events,
        TaskRepository tasks,
        JobProjectService jobProjects,
        CredentialService creds,
        ISandboxService sandbox,
        JobTokenService jobTokens,
        JobCapabilityResolver capabilities,
        ISystemScopeFactory scopes,
        ILogger<JobProvisioner> logger)
    {
        _jobs = jobs;
        _events = events;
        _tasks = tasks;
        _jobProjects = jobProjects;
        _creds = creds;
        _sandbox = sandbox;
        _jobTokens = jobTokens;
        _capabilities = capabilities;
        _scopes = scopes;
        _logger = logger;
    }

    public async Task ProvisionAsync(string jobId, CancellationToken ct = default)
    {
        // Provisioning is driven by a queue message carrying only an id, so the tenant is resolved first.
        var scope = await _scopes.ForJobAsync(jobId);
        if (scope is null) return;

        var job = await _jobs.GetByIdAsync(scope, jobId);
        if (job is null) return;

        try
        {
            job.Status = JobStatuses.Provisioning;
            await _jobs.UpdateAsync(scope, job);

            // Repo-less sessions have no repo/branch — nothing to resolve or clone.
            if (!string.IsNullOrWhiteSpace(job.RepoUrl) && RepoBranchResolver.IsDefaultBranch(job.Branch))
                await _jobProjects.ResolveJobBranchAsync(job, job.Branch);

            var gitCredential = await _creds.ResolveCredentialAsync(job.CredentialName, job.RepoUrl);
            if (gitCredential is null)
                _logger.LogWarning("Job {JobId}: no git credential resolved for {Repo}", job.Id, job.RepoUrl);

            var jobToken = await MintJobTokenAsync(job, ct);

            var info = await _sandbox.ProvisionAsync(job, gitCredential, jobToken, ct);

            job.ContainerId = info.ContainerId;
            job.ContainerHost = info.Host;
            job.ContainerPort = info.Port;

            await _events.AppendAsync(scope, new JobEvent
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
            await _jobs.UpdateAsync(scope, job);

            await _events.AppendAsync(scope, new JobEvent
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
            // A Failed job with a blank errorMessage tells the user nothing and costs a debugging
            // round; fall back to the exception type rather than showing them nothing.
            job.ErrorMessage = string.IsNullOrWhiteSpace(ex.Message) ? ex.GetType().Name : ex.Message;
            job.CompletedAt = DateTime.UtcNow;
            await _jobs.UpdateAsync(scope, job);
            await TaskLifecycle.SyncFromJobAsync(_tasks, job);
        }
    }

    /// <summary>
    /// Mints the job-bound agent token injected as ORCA_TOKEN, replacing the shared
    /// <c>Orchestra.Worker</c> app-role credential.
    ///
    /// Returns null when no token can be minted. That is a deliberate hard stop rather than a
    /// fallback: the point of this token is that the job id is signed rather than asserted, so
    /// handing the sandbox a broader credential when the narrow one is unavailable would reinstate
    /// exactly the hole being closed. The sandbox still boots — it simply has no API authority.
    /// </summary>
    private async Task<MintedJobToken?> MintJobTokenAsync(Job job, CancellationToken ct)
    {
        if (!_jobTokens.IsConfigured)
        {
            _logger.LogWarning(
                "Job {JobId}: Orchestra:JobToken:SigningKey is not configured — sandbox will receive no API token",
                job.Id);
            return null;
        }

        // The job's tenant is now written explicitly at creation (phase 5 removed the transitional
        // column default that used to supply it). A job with no tenant is a bug, not a default — it
        // gets no token rather than a token pinned to a guessed tenant.
        var tenantId = job.TenantId;
        if (string.IsNullOrEmpty(tenantId))
        {
            _logger.LogError("Job {JobId}: no tenant on the job row — cannot mint a job token", job.Id);
            return null;
        }

        var scope = AccessScope.Of(job);
        var resolved = await _capabilities.ResolveAsync(scope, job, ct);
        if (resolved is null)
        {
            _logger.LogError("Job {JobId}: could not resolve an agent identity — cannot mint a job token", job.Id);
            return null;
        }

        var token = _jobTokens.Mint(tenantId, job.Id, resolved.AgentPrincipalId, resolved.Capabilities);

        await _events.AppendAsync(scope, new JobEvent
        {
            Id = Guid.NewGuid().ToString("N")[..12],
            JobId = job.Id,
            EventType = "job.token.minted",
            Data = System.Text.Json.JsonSerializer.Serialize(new
            {
                jobId = job.Id,
                identity = resolved.IdentitySlug,
                capabilities = resolved.Capabilities.OrderBy(c => c).ToArray(),
                expiresAt = token.ExpiresAt,
            }),
            CreatedAt = DateTime.UtcNow,
        });

        return token;
    }
}
