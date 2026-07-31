using System.Text;
using Microsoft.Extensions.Logging;
using Orchestra.Data;
using Orchestra.Domain.Models;

namespace Orchestra.Orchestration.Services;

/// <summary>
/// Generates comprehensive summaries of completed job runs by analyzing structured event data and task metadata.
/// Includes both structured stats (turns, files, tasks) and AI-generated narrative.
/// Uses database records (tasks, events) instead of text parsing for accuracy.
/// </summary>
public class JobSummarizer
{
    private readonly JobEventRepository _events;
    private readonly TaskRepository _tasks;
    private readonly AiSummaryGenerator _aiGenerator;
    private readonly ILogger<JobSummarizer> _logger;

    public JobSummarizer(
        JobEventRepository events,
        TaskRepository tasks,
        AiSummaryGenerator aiGenerator,
        ILogger<JobSummarizer> logger)
    {
        _events = events;
        _tasks = tasks;
        _aiGenerator = aiGenerator;
        _logger = logger;
    }

    /// <summary>
    /// Generates a comprehensive summary for a completed job based on structured task data, events, and AI narrative.
    /// Format: "✓ [TASK_TITLE] [N turns] [Key actions] | [AI narrative]"
    /// Example: "✓ Ch 07 Types Values Nullability: 5 turns, 3 files written | Agent reviewed chapter, found 2 typos (fixed), confirmed word count target."
    /// </summary>
    public async Task<string> SummarizeJobAsync(Job job, CancellationToken ct = default)
    {
        if (string.IsNullOrWhiteSpace(job.Id))
            return "";

        try
        {
            // Summarization acts on an already-loaded job.
            var scope = AccessScope.Of(job);

            var events = (await _events.GetByJobIdAsync(scope, job.Id)).ToList();
            if (events.Count == 0)
                return job.Status == JobStatuses.Completed ? "✓ Job completed" : $"✗ Job {job.Status}";

            // Generate structured summary (stats)
            var structuredSummary = GenerateStructuredSummary(scope, job, events);

            // Generate AI narrative (non-blocking)
            string? taskTitle = null;
            if (!string.IsNullOrEmpty(job.TaskId))
            {
                try
                {
                    var task = await _tasks.GetByIdAsync(scope, job.TaskId);
                    taskTitle = task?.Title;
                }
                catch (Exception ex)
                {
                    _logger.LogWarning(ex, "Failed to load task {TaskId}", job.TaskId);
                }
            }

            var narrative = await _aiGenerator.GenerateNarrativeAsync(
                job,
                taskTitle ?? "(Unknown task)",
                events,
                ct);

            // Combine structured + narrative
            if (!string.IsNullOrEmpty(narrative))
                return $"{structuredSummary} | {narrative}";

            return structuredSummary;
        }
        catch (Exception ex)
        {
            _logger.LogError(ex, "Failed to summarize job {JobId}", job.Id);
            return job.Status == JobStatuses.Completed
                ? "✓ Job completed (summary generation failed)"
                : $"✗ Job {job.Status} (summary generation failed)";
        }
    }

    private string GenerateStructuredSummary(AccessScope scope, Job job, List<JobEvent> events)
    {
        var summary = new StringBuilder();
        var outcome = JobLifecycle.AnalyzeOutcome(job, events);

        // Status indicator — prefer event-derived outcome over a stale Completed row
        var statusEmoji = outcome.Succeeded ? "✓" : "✗";
        summary.Append($"{statusEmoji} ");

        // Get task title from database (structured, not parsed)
        var taskTitle = "";
        if (!string.IsNullOrEmpty(job.TaskId))
        {
            try
            {
                var task = _tasks.GetByIdAsync(scope, job.TaskId).GetAwaiter().GetResult();
                taskTitle = task?.Title ?? "";
            }
            catch { }
        }

        if (!string.IsNullOrEmpty(taskTitle))
            summary.Append($"{taskTitle}: ");

        // Analyze events for metrics
        var stats = AnalyzeEvents(events, job);

        // Build stats string
        var parts = new List<string>();
        
        if (stats.TurnCount > 0)
            parts.Add($"{stats.TurnCount} turn{(stats.TurnCount > 1 ? "s" : "")}");

        if (stats.FilesWritten > 0)
            parts.Add($"{stats.FilesWritten} file{(stats.FilesWritten > 1 ? "s" : "")} written");

        if (stats.TasksCreated > 0)
            parts.Add($"{stats.TasksCreated} task{(stats.TasksCreated > 1 ? "s" : "")} created");

        if (stats.CommitsPushed > 0)
            parts.Add($"{stats.CommitsPushed} commit{(stats.CommitsPushed > 1 ? "s" : "")} pushed");

        summary.Append(string.Join(", ", parts.Where(p => !string.IsNullOrEmpty(p))));

        // Outcome details (timeouts, rate limits, exit reason)
        if (!outcome.Succeeded)
        {
            var notes = JobLifecycle.FormatOutcomeNotes(outcome);
            if (!string.IsNullOrEmpty(notes))
                summary.Append($" — {notes}");
        }

        // Add PR status if applicable
        if (!string.IsNullOrEmpty(job.PrUrl))
            summary.Append($" (PR #{job.PrId})");

        // Add error message if failed (when not already covered by outcome notes)
        if (!outcome.Succeeded && !string.IsNullOrWhiteSpace(job.ErrorMessage)
            && !summary.ToString().Contains(job.ErrorMessage, StringComparison.Ordinal))
            summary.Append($" — {job.ErrorMessage}");

        return summary.ToString();
    }

    private (int TurnCount, int FilesWritten, int TasksCreated, int CommitsPushed) AnalyzeEvents(
        List<JobEvent> events, Job job)
    {
        // Count structured events from database
        int turns = 0, files = 0, tasks = 0, commits = 0;

        foreach (var evt in events)
        {
            switch (evt.EventType)
            {
                case "turn_end":
                    turns++;
                    break;
                case "tool_execution_end" when evt.Data?.Contains("\"toolName\":\"write\"") == true:
                    files++;
                    break;
                case "orca_task_create":
                    tasks++;
                    break;
                case "git.branch-pushed":
                    commits++;
                    break;
            }
        }

        return (turns, files, tasks, commits);
    }
}
