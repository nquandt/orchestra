using Orchestra.Data;
using Orchestra.Domain.Models;

namespace Orchestra.Orchestration.Services;

/// <summary>
/// Heals jobs whose DB row is out of sync with persisted events (e.g. handoff/status race).
/// </summary>
public class JobReconcileService
{
    public record Result(bool Reconciled, Job Job, PullRequestResult? PullRequest = null);

    public async Task<Result> TryReconcileAsync(
        Job job,
        IEnumerable<JobEvent> events,
        JobRepository jobs)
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
        var result = await TryReconcileAsync(job, events, jobs);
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
