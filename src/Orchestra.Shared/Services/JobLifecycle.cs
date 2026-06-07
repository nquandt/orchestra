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
    /// Worker idle timeout after a turn (mirrors worker.mjs).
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
}
