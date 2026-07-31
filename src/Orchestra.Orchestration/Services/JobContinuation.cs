using System.Text;
using System.Text.Json;
using Orchestra.Domain.Models;

namespace Orchestra.Orchestration.Services;

/// <summary>
/// Job continuation: start a new autonomous run on the same work branch as a
/// terminal job, with prior-run context injected into the prompt. Complements
/// in-session follow-ups (running jobs) and remote-session attach.
/// </summary>
public static class JobContinuation
{
    public const string ContinuedFromPrefix = "continued-from:";

    public static (bool Ok, string? Error) CanContinue(Job source)
    {
        if (JobSessionKinds.IsRemote(source))
            return (false, "Remote sessions cannot be continued as jobs — use orca agent tui --attach.");

        if (!JobStatuses.IsAny(source.Status, JobStatuses.Completed, JobStatuses.Failed, JobStatuses.Cancelled))
            return (false, $"Job is still active (status={source.Status}) — use follow-up instead.");

        if (string.IsNullOrWhiteSpace(source.RepoUrl))
            return (false, "Job has no repository — nothing to continue on a branch.");

        return (true, null);
    }

    /// <summary>Work branch the continuation sandbox should clone and push to.</summary>
    public static string ResolveWorkBranch(Job source) =>
        string.IsNullOrWhiteSpace(source.WorkBranch)
            ? $"orchestra/{source.Id}"
            : source.WorkBranch.Trim();

    public static bool UsesPresetWorkBranch(Job job) =>
        !JobSessionKinds.IsRemote(job)
        && !string.IsNullOrWhiteSpace(job.WorkBranch)
        && !string.Equals(job.WorkBranch, $"orchestra/{job.Id}", StringComparison.OrdinalIgnoreCase);

    public static Job CreateContinuedJob(Job source, string prompt, string? model, string workBranch) =>
        new()
        {
            TaskId = source.TaskId,
            ProjectId = source.ProjectId,
            RepoUrl = source.RepoUrl,
            Branch = source.Branch,
            CredentialName = source.CredentialName,
            Model = string.IsNullOrWhiteSpace(model) ? source.Model : model!.Trim(),
            Prompt = prompt,
            WorkBranch = workBranch,
            // TriggeredByJobId captures the relationship: this job is a continuation of source job.
            // ActorType='system' indicates it was created by platform automation, not by an agent or user.
            ActorType = ActorTypes.System,
            ActorId = SystemActors.JobContinuation,
            TriggeredByJobId = source.Id,
            Origin = Origins.Processor,
            CreatedBy = $"{ContinuedFromPrefix}{source.Id}",
            ReposJson = source.ReposJson,
            Status = JobStatuses.Queued,
        };

    public static string BuildPrompt(
        Job source,
        AgentTask? task,
        IEnumerable<JobEvent> events,
        string? extraInstructions)
    {
        var list = events as IList<JobEvent> ?? events.ToList();
        var outcome = JobLifecycle.AnalyzeOutcome(source, list);
        var sb = new StringBuilder();

        sb.AppendLine($"Continue work from job {source.Id} (status: {source.Status}).");
        sb.AppendLine("Pick up where the prior run left off on the work branch below. Do NOT restart unrelated exploration.");
        sb.AppendLine();

        sb.AppendLine("Prior run:");
        sb.AppendLine($"- Work branch: {ResolveWorkBranch(source)}");
        if (!string.IsNullOrEmpty(source.GitCommitSha))
            sb.AppendLine($"- Last pushed commit: {source.GitCommitSha}");
        if (!string.IsNullOrEmpty(source.PrUrl))
            sb.AppendLine($"- PR: {source.PrUrl} ({source.PrStatus ?? "unknown"})");
        if (!string.IsNullOrEmpty(source.ResultSummary))
            sb.AppendLine($"- Summary: {source.ResultSummary}");
        if (!string.IsNullOrEmpty(source.ErrorMessage))
            sb.AppendLine($"- Error: {source.ErrorMessage}");
        if (!string.IsNullOrEmpty(outcome.ExitReason))
            sb.AppendLine($"- Exit: {outcome.ExitReason}");

        var turns = list.Count(e => e.EventType == "turn_end");
        if (turns > 0)
            sb.AppendLine($"- Turns: {turns}");

        var lastAssistant = ExtractLastAssistantText(list);
        if (!string.IsNullOrEmpty(lastAssistant))
        {
            sb.AppendLine();
            sb.AppendLine("Last assistant message:");
            sb.AppendLine(lastAssistant);
        }

        sb.AppendLine();
        if (task is not null)
        {
            sb.AppendLine(TaskJobService.BuildPrompt(task));
        }
        else if (!string.IsNullOrWhiteSpace(source.Prompt))
        {
            sb.AppendLine("Original job prompt:");
            sb.AppendLine(source.Prompt.Trim());
        }

        if (!string.IsNullOrWhiteSpace(extraInstructions))
        {
            sb.AppendLine();
            sb.AppendLine("Additional instructions:");
            sb.AppendLine(extraInstructions.Trim());
        }

        sb.AppendLine();
        sb.AppendLine($"Full prior event log: orca job events {source.Id}");

        return sb.ToString().Trim();
    }

    private static string? ExtractLastAssistantText(IList<JobEvent> events)
    {
        var lastMsg = events
            .Where(e => e.EventType == "message_end"
                && e.Data?.Contains("\"role\":\"assistant\"", StringComparison.Ordinal) == true)
            .LastOrDefault();
        if (lastMsg?.Data is null) return null;

        try
        {
            using var doc = JsonDocument.Parse(lastMsg.Data);
            if (!doc.RootElement.TryGetProperty("message", out var message)) return null;
            if (!message.TryGetProperty("content", out var content)) return null;

            if (content.ValueKind == JsonValueKind.String)
                return Truncate(content.GetString(), 600);

            if (content.ValueKind == JsonValueKind.Array)
            {
                var sb = new StringBuilder();
                foreach (var part in content.EnumerateArray())
                {
                    if (part.TryGetProperty("type", out var type) && type.GetString() == "text"
                        && part.TryGetProperty("text", out var text))
                    {
                        var t = text.GetString();
                        if (!string.IsNullOrEmpty(t))
                            sb.AppendLine(t);
                    }
                }
                var joined = sb.ToString().Trim();
                return string.IsNullOrEmpty(joined) ? null : Truncate(joined, 600);
            }
        }
        catch { }

        return null;
    }

    private static string Truncate(string? text, int max)
    {
        if (string.IsNullOrEmpty(text)) return "";
        return text.Length <= max ? text : text[..max] + "…";
    }
}
