using System.Text.Json;
using Orchestra.Domain.Models;

namespace Orchestra.Orchestration.Services;

/// <summary>
/// Explains why auto-PR did or did not run for a completed job.
/// </summary>
public static class JobDiagnostics
{
    public record EventSummary(string Id, string EventType, DateTime CreatedAt, string? DataPreview);

    public record Result(
        string JobId,
        string Status,
        string? RepoUrl,
        string? WorkBranch,
        string? GitCommitSha,
        string? PrUrl,
        int? PrId,
        string? PrProvider,
        string? PrStatus,
        bool WouldAutoCreatePr,
        IReadOnlyList<string> AutoPrBlockers,
        bool? HandoffHasMergeableChanges,
        int GitBranchPushedCount,
        bool PrCreated,
        string? PrFailedError,
        IReadOnlyList<EventSummary> KeyEvents);

    public static Result Analyze(Job job, IEnumerable<JobEvent> events)
    {
        var list = events.OrderBy(e => e.CreatedAt).ThenBy(e => e.Id).ToList();
        var blockers = new List<string>();

        if (job.Status != JobStatuses.Completed)
            blockers.Add($"job_not_completed:{job.Status}");
        if (!string.IsNullOrEmpty(job.PrUrl))
            blockers.Add("pr_already_exists");
        if (string.IsNullOrEmpty(job.RepoUrl))
            blockers.Add("no_repo_url");
        if (string.IsNullOrEmpty(job.GitCommitSha))
            blockers.Add("no_git_commit_sha");

        var handoffEvt = list.LastOrDefault(e => e.EventType == "worker.completed")
            ?? list.LastOrDefault(e => e.EventType == "job.handoff");
        var handoffData = handoffEvt?.Data;

        bool? handoffMergeable = null;
        if (!string.IsNullOrEmpty(handoffData))
            handoffMergeable = JobLifecycle.HandoffHasMergeableChanges(handoffData);

        if (handoffMergeable == false && !string.IsNullOrEmpty(job.GitCommitSha))
            blockers.Add("handoff_has_mergeable_changes_false");

        var wouldAuto = JobLifecycle.ShouldAttemptAutoPullRequest(job, handoffData);
        if (!wouldAuto && blockers.Count == 0)
            blockers.Add("auto_pr_gate_not_satisfied");

        var prFailed = list.LastOrDefault(e => e.EventType == "pr.failed");
        string? prFailedError = null;
        if (prFailed is not null)
        {
            prFailedError = TryParseError(prFailed.Data);
            blockers.Add("pr_create_failed");
        }

        var gitPushes = list.Count(e => e.EventType == "git.branch-pushed");
        var prCreated = list.Any(e => e.EventType == "pr.created");

        var keyTypes = new HashSet<string>(StringComparer.OrdinalIgnoreCase)
        {
            "git.branch-pushed", "git.push-failed", "git.no-changes",
            "job.handoff", "worker.completed", "worker.error", "worker_error",
            "pr.created", "pr.failed",
        };

        var keyEvents = list
            .Where(e => keyTypes.Contains(e.EventType))
            .Select(e => new EventSummary(
                e.Id,
                e.EventType,
                e.CreatedAt,
                Truncate(e.Data, 300)))
            .ToList();

        return new Result(
            job.Id,
            job.Status.ToString(),
            job.RepoUrl,
            job.WorkBranch,
            job.GitCommitSha,
            job.PrUrl,
            job.PrId,
            job.PrProvider,
            job.PrStatus,
            wouldAuto && prFailed is null,
            blockers,
            handoffMergeable,
            gitPushes,
            prCreated,
            prFailedError,
            keyEvents);
    }

    private static string? TryParseError(string? data)
    {
        if (string.IsNullOrEmpty(data)) return null;
        try
        {
            using var doc = JsonDocument.Parse(data);
            if (doc.RootElement.TryGetProperty("error", out var err))
                return err.GetString();
        }
        catch { }
        return Truncate(data, 200);
    }

    private static string? Truncate(string? value, int max) =>
        value is null ? null : value.Length <= max ? value : value[..max] + "…";
}
