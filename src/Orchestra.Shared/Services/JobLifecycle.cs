using System.Text.Json;
using Orchestra.Shared.Models;

namespace Orchestra.Shared.Services;

/// <summary>
/// Pure job status + handoff rules — unit-tested, used by Processor.
/// </summary>
public static class JobLifecycle
{
    /// <summary>
    /// After a pi turn ends: WaitingHuman if blocked, otherwise Paused (optional follow-up window).
    /// Worker exit → Completed is handled separately on worker.completed.
    /// </summary>
    public static JobStatus StatusAfterAgentEnd(bool needsHuman) =>
        needsHuman ? JobStatus.WaitingHuman : JobStatus.Paused;

    public static bool ParseAgentEndNeedsHuman(string? data)
    {
        if (string.IsNullOrEmpty(data)) return false;
        try
        {
            using var doc = JsonDocument.Parse(data);
            return doc.RootElement.TryGetProperty("needsHuman", out var nh) && nh.GetBoolean();
        }
        catch
        {
            return false;
        }
    }

    public static bool ParseAgentEndAutonomousExit(string? data)
    {
        if (string.IsNullOrEmpty(data)) return false;
        try
        {
            using var doc = JsonDocument.Parse(data);
            return doc.RootElement.TryGetProperty("autonomousExit", out var ae) && ae.GetBoolean();
        }
        catch
        {
            return false;
        }
    }

    public static bool ApplyHandoff(Job job, string? data)
    {
        if (string.IsNullOrEmpty(data)) return false;
        try
        {
            using var doc = JsonDocument.Parse(data);
            var root = doc.RootElement;
            var handoff = root.TryGetProperty("handoff", out var nested) ? nested : root;

            var changed = false;
            if (TrySetString(handoff, "summary", v => job.ResultSummary = v)) changed = true;
            if (TrySetString(handoff, "prDescription", v => job.PrDescription = v)) changed = true;
            if (TrySetString(handoff, "workBranch", v => job.WorkBranch = v)) changed = true;
            if (TrySetString(handoff, "commitSha", v => job.GitCommitSha = v)) changed = true;
            return changed;
        }
        catch
        {
            return false;
        }
    }

    public static void ApplyGitPush(Job job, string? data)
    {
        if (string.IsNullOrEmpty(data)) return;
        try
        {
            using var doc = JsonDocument.Parse(data);
            var root = doc.RootElement;
            if (root.TryGetProperty("branch", out var branch))
                job.WorkBranch = branch.GetString();
            if (root.TryGetProperty("commitSha", out var sha))
                job.GitCommitSha = sha.GetString();
        }
        catch { }
    }

    /// <summary>
    /// Backfill WorkBranch / GitCommitSha from persisted job events when the processor
    /// did not update the Jobs row (e.g. older processor builds).
    /// </summary>
    private static readonly JobStatus[] ActiveJobStatuses =
    [
        JobStatus.Queued,
        JobStatus.Provisioning,
        JobStatus.Running,
        JobStatus.Paused,
        JobStatus.WaitingHuman,
    ];

    /// <summary>
    /// Heal jobs stuck active after <c>worker.completed</c> was persisted (e.g. handoff race).
    /// </summary>
    public static bool ReconcileTerminalFromEvents(Job job, IEnumerable<JobEvent> events)
    {
        if (!ActiveJobStatuses.Contains(job.Status))
            return false;

        var list = events as IList<JobEvent> ?? events.ToList();
        var completedEvt = list.LastOrDefault(e => e.EventType == "worker.completed");
        if (completedEvt is null)
            return false;

        job.Status = JobStatus.Completed;
        job.CompletedAt = completedEvt.CreatedAt;
        job.ErrorMessage = null;
        ApplyHandoff(job, completedEvt.Data);
        return true;
    }

    public static bool HydrateGitFromEvents(Job job, IEnumerable<JobEvent> events)
    {
        if (!string.IsNullOrEmpty(job.GitCommitSha) && !string.IsNullOrEmpty(job.WorkBranch))
            return false;

        var changed = false;
        foreach (var evt in events.OrderByDescending(e => e.CreatedAt).ThenByDescending(e => e.Id))
        {
            if (evt.EventType == "git.branch-pushed")
            {
                var shaBefore = job.GitCommitSha;
                ApplyGitPush(job, evt.Data);
                if (job.GitCommitSha != shaBefore) changed = true;
            }
            else if (evt.EventType is "worker.completed" or "job.handoff")
            {
                if (ApplyHandoff(job, evt.Data)) changed = true;
            }

            if (!string.IsNullOrEmpty(job.GitCommitSha))
                break;
        }

        return changed;
    }

    /// <summary>
    /// Whether a completed job with pushed commits should automatically open a PR.
    /// GitCommitSha is set only after a successful push (git.branch-pushed or handoff commitSha).
    /// </summary>
    public static bool ShouldAutoCreatePullRequest(Job job, bool autoCreateEnabled = true) =>
        autoCreateEnabled
        && job.Status == JobStatus.Completed
        && string.IsNullOrEmpty(job.PrUrl)
        && !string.IsNullOrEmpty(job.GitCommitSha)
        && !string.IsNullOrEmpty(job.RepoUrl);

    /// <summary>
    /// Whether to attempt auto-PR on job completion. When <see cref="Job.GitCommitSha"/> is
    /// already set (from <c>git.branch-pushed</c>), a successful push is sufficient — do not
    /// let a pessimistic handoff <c>hasMergeableChanges: false</c> block PR creation.
    /// </summary>
    public static bool ShouldAttemptAutoPullRequest(Job job, string? handoffData, bool autoCreateEnabled = true)
    {
        if (!ShouldAutoCreatePullRequest(job, autoCreateEnabled))
            return false;
        if (!string.IsNullOrEmpty(job.GitCommitSha))
            return true;
        if (string.IsNullOrEmpty(handoffData))
            return false;
        return HandoffHasMergeableChanges(handoffData);
    }

    /// <summary>
    /// Worker handoff includes this when commits were pushed and are ahead of trunk.
    /// </summary>
    public static bool HandoffHasMergeableChanges(string? data)
    {
        if (string.IsNullOrEmpty(data)) return false;
        try
        {
            using var doc = JsonDocument.Parse(data);
            var handoff = GetHandoffElement(doc.RootElement);
            if (handoff.TryGetProperty("hasMergeableChanges", out var flag) && flag.ValueKind == JsonValueKind.True)
                return true;
            if (handoff.TryGetProperty("hasMergeableChanges", out flag) && flag.ValueKind == JsonValueKind.False)
                return false;
            if (handoff.TryGetProperty("commitsAheadOfTrunk", out var ahead)
                && ahead.TryGetInt32(out var count))
                return count > 0;
            if (handoff.TryGetProperty("diffStat", out var diff))
            {
                var text = diff.GetString()?.Trim();
                if (!string.IsNullOrEmpty(text)) return true;
            }
            return handoff.TryGetProperty("commitSha", out var sha)
                && !string.IsNullOrWhiteSpace(sha.GetString());
        }
        catch
        {
            return false;
        }
    }

    public static string? ParseHandoffPrTitle(string? data)
    {
        if (string.IsNullOrEmpty(data)) return null;
        try
        {
            using var doc = JsonDocument.Parse(data);
            var handoff = GetHandoffElement(doc.RootElement);
            if (!handoff.TryGetProperty("prTitle", out var prop)) return null;
            var title = prop.GetString()?.Trim();
            return string.IsNullOrEmpty(title) ? null : title;
        }
        catch
        {
            return null;
        }
    }

    /// <summary>
    /// Worker idle timeout after a turn (mirrors Orchestra.Worker src/config.ts resolveIdleTimeoutMs).
    /// </summary>
    public static int ResolveIdleTimeoutMs(
        bool autonomous,
        bool needsHuman,
        int interactiveIdleMs,
        int autonomousIdleMs,
        int waitingHumanMs)
    {
        if (needsHuman) return waitingHumanMs;
        if (autonomous) return autonomousIdleMs;
        return interactiveIdleMs;
    }

    private static bool TrySetString(JsonElement parent, string name, Action<string> setter)
    {
        if (!parent.TryGetProperty(name, out var prop)) return false;
        var text = prop.GetString();
        if (string.IsNullOrWhiteSpace(text)) return false;
        setter(text);
        return true;
    }

    private static JsonElement GetHandoffElement(JsonElement root) =>
        root.TryGetProperty("handoff", out var nested) ? nested : root;
}
