using Orchestra.Data;
using Orchestra.Domain.Models;

namespace Orchestra.Orchestration.Services;

/// <summary>
/// Heals jobs whose DB row is out of sync with persisted events (e.g. handoff/status race).
/// </summary>
public class JobReconcileService
{
    private readonly ISandboxService _sandbox;

    public JobReconcileService(ISandboxService sandbox) => _sandbox = sandbox;

    public record Result(bool Reconciled, Job Job, PullRequestResult? PullRequest = null);

    public async Task<Result> TryReconcileAsync(
        Job job,
        IEnumerable<JobEvent> events,
        JobRepository jobs,
        CancellationToken ct = default)
    {
        var reconciled = false;

        if (string.IsNullOrEmpty(job.GitCommitSha) && JobLifecycle.HydrateGitFromEvents(job, events))
        {
            await jobs.UpdateGitFieldsAsync(job);
            reconciled = true;
        }

        if (JobLifecycle.ReconcileTerminalFromEvents(job, events))
        {
            await jobs.CompleteWithHandoffAsync(job);
            reconciled = true;
        }
        else if (JobStatuses.Active.Any(s => JobStatuses.Is(job.Status, s))
                 && !string.IsNullOrEmpty(job.ContainerId))
        {
            var sandboxState = await _sandbox.TryGetLifecycleStateAsync(job.ContainerId, ct);
            if (JobLifecycle.ReconcileSandboxStopped(job, sandboxState))
            {
                await jobs.UpdateAsync(job);
                reconciled = true;
            }
        }

        return new Result(reconciled, job);
    }

    public async Task<Result> TryReconcileWithAutoPrAsync(
        Job job,
        IEnumerable<JobEvent> events,
        JobRepository jobs,
        JobEventRepository jobEvents,
        JobPullRequestService prService,
        TaskRepository? tasks = null,
        CancellationToken ct = default)
    {
        var result = await TryReconcileAsync(job, events, jobs, ct);
        if (result.Job.Status != JobStatuses.Completed || !string.IsNullOrEmpty(result.Job.PrUrl))
            return result;

        if (!prService.ShouldAutoCreate(result.Job))
            return result;

        try
        {
            var handoffEvt = events.LastOrDefault(e => e.EventType == "worker.completed");
            var pr = await prService.TryAutoCreateAsync(
                result.Job, jobs, jobEvents, tasks: null, handoffEvt?.Data, ct);
            return result with { PullRequest = pr };
        }
        catch
        {
            // Status heal succeeded; PR can be retried via POST /api/jobs/{id}/pr
            return result;
        }
    }
}
