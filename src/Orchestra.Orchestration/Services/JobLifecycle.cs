using System.Text.Json;
using System.Text.RegularExpressions;
using Orchestra.Domain.Models;

namespace Orchestra.Orchestration.Services;

/// <summary>
/// Pure job status + handoff rules — unit-tested, used by Processor.
/// </summary>
public static partial class JobLifecycle
{
    /// <summary>
    /// After a pi turn ends: WaitingHuman if blocked, otherwise Paused (optional follow-up window).
    /// Worker exit → Completed is handled separately on worker.completed.
    /// </summary>
    public static string StatusAfterAgentEnd(bool needsHuman) =>
        needsHuman ? JobStatuses.WaitingHuman : JobStatuses.Paused;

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

    /// <summary>
    /// Reads explicit handoff success. Missing field defaults to true for older workers.
    /// </summary>
    public static bool ParseHandoffSuccess(string? data)
    {
        if (string.IsNullOrEmpty(data)) return true;
        try
        {
            using var doc = JsonDocument.Parse(data);
            var handoff = GetHandoffElement(doc.RootElement);
            if (handoff.TryGetProperty("success", out var prop))
                return prop.ValueKind == JsonValueKind.True;
            return true;
        }
        catch
        {
            return true;
        }
    }

    public static string? ParseHandoffExitReason(string? data)
    {
        if (string.IsNullOrEmpty(data)) return null;
        try
        {
            using var doc = JsonDocument.Parse(data);
            var handoff = GetHandoffElement(doc.RootElement);
            if (!handoff.TryGetProperty("exitReason", out var prop)) return null;
            var text = prop.GetString()?.Trim();
            return string.IsNullOrEmpty(text) ? null : text;
        }
        catch
        {
            return null;
        }
    }

    /// <summary>
    /// Terminal job status from worker.completed payload (handoff success / exitReason).
    /// </summary>
    public static (string Status, string? ErrorMessage) ResolveTerminalStatusFromWorkerCompleted(string? data)
    {
        if (ParseHandoffSuccess(data))
            return (JobStatuses.Completed, null);

        var reason = ParseHandoffExitReason(data) ?? "Worker reported unsuccessful exit";
        return (JobStatuses.Failed, reason);
    }

    public record JobOutcomeAnalysis(
        bool Succeeded,
        string? ExitReason,
        int RateLimitEvents,
        bool HardTimeout,
        bool PromptTimeout,
        bool HasWorkerError,
        bool NoGitChanges);

    /// <summary>
    /// Structured outcome from job row + persisted events (for summaries and legacy heal).
    /// </summary>
    public static JobOutcomeAnalysis AnalyzeOutcome(Job job, IEnumerable<JobEvent> events)
    {
        var list = events as IList<JobEvent> ?? events.ToList();
        var handoffEvt = list.LastOrDefault(e => e.EventType == "worker.completed");
        var exitReason = ParseHandoffExitReason(handoffEvt?.Data);
        var explicitSuccess = ParseHandoffSuccess(handoffEvt?.Data);

        var hardTimeout = EventReasonContains(list, "git.no-changes", "worker hard timeout")
            || (exitReason?.Contains("hard timeout", StringComparison.OrdinalIgnoreCase) ?? false);
        var promptTimeout = list.Any(e => e.EventType == "worker.prompt_timeout");
        var hasWorkerError = list.Any(e => e.EventType is "worker.error" or "worker_error");
        var rateLimits = list.Count(e => e.EventType == "worker.rate_limited");
        var noGitChanges = list.Any(e => e.EventType == "git.no-changes");

        var succeeded = JobStatuses.IsAny(job.Status, JobStatuses.Failed, JobStatuses.Cancelled)
            ? false
            : !explicitSuccess
                ? false
                : hardTimeout || hasWorkerError
                    ? false
                    : JobStatuses.Is(job.Status, JobStatuses.Completed);

        if (!succeeded && string.IsNullOrEmpty(exitReason))
        {
            if (hardTimeout) exitReason = "Worker hard timeout";
            else if (promptTimeout) exitReason = "Prompt turn timed out";
            else if (hasWorkerError) exitReason = ParseLastWorkerError(list);
            else if (!string.IsNullOrWhiteSpace(job.ErrorMessage)) exitReason = job.ErrorMessage;
        }

        return new JobOutcomeAnalysis(
            succeeded,
            exitReason,
            rateLimits,
            hardTimeout,
            promptTimeout,
            hasWorkerError,
            noGitChanges);
    }

    public static string FormatOutcomeNotes(JobOutcomeAnalysis outcome)
    {
        var notes = new List<string>();
        if (outcome.HardTimeout) notes.Add("hard timeout");
        if (outcome.PromptTimeout) notes.Add("prompt timeout");
        if (outcome.RateLimitEvents > 0)
            notes.Add($"{outcome.RateLimitEvents} rate-limit wait{(outcome.RateLimitEvents == 1 ? "" : "s")}");
        if (outcome.NoGitChanges && outcome.HardTimeout) notes.Add("no changes pushed");
        if (!string.IsNullOrWhiteSpace(outcome.ExitReason)) notes.Add(outcome.ExitReason);
        return string.Join("; ", notes.Distinct(StringComparer.OrdinalIgnoreCase));
    }

    private static bool EventReasonContains(IEnumerable<JobEvent> events, string eventType, string reasonFragment)
    {
        foreach (var evt in events.Where(e => e.EventType == eventType))
        {
            if (evt.Data?.Contains(reasonFragment, StringComparison.OrdinalIgnoreCase) == true)
                return true;
        }
        return false;
    }

    private static string? ParseLastWorkerError(IList<JobEvent> events)
    {
        var errEvt = events.LastOrDefault(e => e.EventType is "worker.error" or "worker_error");
        if (errEvt?.Data is null) return null;
        try
        {
            using var doc = JsonDocument.Parse(errEvt.Data);
            if (doc.RootElement.TryGetProperty("error", out var err))
                return err.GetString();
        }
        catch { }
        return null;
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
    public static bool ReconcileTerminalFromEvents(Job job, IEnumerable<JobEvent> events)
    {
        if (!JobStatuses.Active.Any(s => JobStatuses.Is(job.Status, s)))
            return false;

        var list = events as IList<JobEvent> ?? events.ToList();
        var completedEvt = list.LastOrDefault(e => e.EventType == "worker.completed");
        var errorEvt = list.LastOrDefault(e => e.EventType is "worker.error" or "worker_error");

        if (errorEvt is not null
            && (completedEvt is null || errorEvt.CreatedAt >= completedEvt.CreatedAt))
        {
            job.Status = JobStatuses.Failed;
            job.ErrorMessage = ParseLastWorkerError(list) ?? "Worker error";
            job.CompletedAt = errorEvt.CreatedAt;
            return true;
        }

        if (completedEvt is null)
            return false;

        var (status, errorMessage) = ResolveTerminalStatusFromWorkerCompleted(completedEvt.Data);
        job.Status = JobStatuses.Normalize(status);
        job.CompletedAt = completedEvt.CreatedAt;
        job.ErrorMessage = errorMessage;
        ApplyHandoff(job, completedEvt.Data);
        return true;
    }

    /// <summary>
    /// Marks active jobs failed when their sandbox VM/container is no longer running
    /// and the worker never emitted a terminal lifecycle event.
    /// </summary>
    public static bool ReconcileSandboxStopped(Job job, string? sandboxLifecycleState)
    {
        if (string.IsNullOrWhiteSpace(job.ContainerId)) return false;
        if (!JobStatuses.Active.Any(s => JobStatuses.Is(job.Status, s))) return false;
        if (string.IsNullOrWhiteSpace(sandboxLifecycleState)) return false;

        if (!sandboxLifecycleState.Contains("stop", StringComparison.OrdinalIgnoreCase)
            && !sandboxLifecycleState.Contains("termin", StringComparison.OrdinalIgnoreCase)
            && !sandboxLifecycleState.Equals("exited", StringComparison.OrdinalIgnoreCase))
            return false;

        job.Status = JobStatuses.Failed;
        job.ErrorMessage =
            "Sandbox stopped before the worker reported completion (platform stop, resource limit, or worker crash during startup validation).";
        job.CompletedAt = DateTime.UtcNow;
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
    /// Remote interactive sessions never auto-PR — the user opens one explicitly via /pr.
    /// </summary>
    public static bool ShouldAutoCreatePullRequest(Job job, bool autoCreateEnabled = true) =>
        autoCreateEnabled
        && !JobSessionKinds.IsRemote(job)
        && JobStatuses.Is(job.Status, JobStatuses.Completed)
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
    /// Extract a human-readable title from <see cref="TaskJobService.BuildPrompt"/> output,
    /// skipping leading <c>Role:</c> metadata lines.
    /// </summary>
    public static string? ParseTaskTitleFromPrompt(string? prompt)
    {
        if (string.IsNullOrWhiteSpace(prompt)) return null;

        foreach (var raw in prompt.Split('\n', StringSplitOptions.TrimEntries | StringSplitOptions.RemoveEmptyEntries))
        {
            var taskMatch = TaskPromptLineRegex().Match(raw);
            if (taskMatch.Success)
                return taskMatch.Groups[1].Value.Trim();

            if (raw.StartsWith("Role:", StringComparison.OrdinalIgnoreCase))
                continue;

            return raw;
        }

        return null;
    }

    /// <summary>
    /// First commit subject from worker handoff <c>commitLog</c> (strips sha and orchestra tag).
    /// </summary>
    public static string? ParseHandoffCommitSubject(string? data)
    {
        if (string.IsNullOrEmpty(data)) return null;
        try
        {
            using var doc = JsonDocument.Parse(data);
            var handoff = GetHandoffElement(doc.RootElement);
            if (!handoff.TryGetProperty("commitLog", out var logProp)) return null;
            var log = logProp.GetString()?.Trim();
            if (string.IsNullOrEmpty(log)) return null;

            var firstLine = log.Split('\n', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries)
                .FirstOrDefault();
            if (string.IsNullOrEmpty(firstLine)) return null;

            var subject = CommitShaPrefixRegex().Replace(firstLine, "");
            subject = OrchestraTagPrefixRegex().Replace(subject, "").Trim();
            return subject.Length > 0 ? subject : null;
        }
        catch
        {
            return null;
        }
    }

    /// <summary>
    /// Best-effort PR title for a job. Prefers agent-authored handoff title, then linked task title,
    /// then structured prompt parsing — never the bare <c>Role:</c> metadata line.
    /// </summary>
    public static string ResolvePrTitle(Job job, string? handoffData = null, string? taskTitle = null)
    {
        var handoffTitle = ParseHandoffPrTitle(handoffData);
        if (!string.IsNullOrWhiteSpace(handoffTitle))
            return handoffTitle.Trim();

        if (!string.IsNullOrWhiteSpace(taskTitle))
            return taskTitle.Trim();

        var fromPrompt = ParseTaskTitleFromPrompt(job.Prompt);
        if (!string.IsNullOrWhiteSpace(fromPrompt))
            return fromPrompt;

        var fromCommit = ParseHandoffCommitSubject(handoffData);
        if (!string.IsNullOrWhiteSpace(fromCommit))
            return fromCommit;

        return $"Orchestra job {job.Id}";
    }

    [GeneratedRegex(@"^Task\s+\S+:\s+(.+)$", RegexOptions.IgnoreCase)]
    private static partial Regex TaskPromptLineRegex();

    [GeneratedRegex(@"^[0-9a-f]{7,40}\s+", RegexOptions.IgnoreCase)]
    private static partial Regex CommitShaPrefixRegex();

    [GeneratedRegex(@"^\[orchestra:[^\]]+\]\s*", RegexOptions.IgnoreCase)]
    private static partial Regex OrchestraTagPrefixRegex();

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
