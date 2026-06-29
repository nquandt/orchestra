using System.Text;
using System.Text.Json;
using Microsoft.Extensions.Logging;
using Orchestra.Shared.Data;
using Orchestra.Shared.Models;

namespace Orchestra.Shared.Services;

/// <summary>
/// Generates comprehensive summaries of completed job runs by analyzing events and emitted stats.
/// Currently builds rule-based summaries; can be extended to call Foundry for AI-generated narrative.
/// </summary>
public class JobSummarizer
{
    private readonly JobEventRepository _events;
    private readonly ILogger<JobSummarizer> _logger;

    public JobSummarizer(JobEventRepository events, ILogger<JobSummarizer> logger)
    {
        _events = events;
        _logger = logger;
    }

    /// <summary>
    /// Generates a comprehensive summary for a completed job based on events and metadata.
    /// Format: "✓ [STATUS] [N turns] [Key findings] [Stats]"
    /// Example: "✓ Ch 07 review: 5 turns, 3 typos fixed, 1 issue flagged, 2k+ words verified, 1 commit"
    /// </summary>
    public async Task<string> SummarizeJobAsync(Job job, CancellationToken ct = default)
    {
        if (string.IsNullOrWhiteSpace(job.Id))
            return "";

        try
        {
            var events = (await _events.GetByJobIdAsync(job.Id)).ToList();
            if (events.Count == 0)
                return job.Status == JobStatus.Completed ? "✓ Job completed" : $"✗ Job {job.Status}";

            var summary = new StringBuilder();

            // Status indicator + task context
            var statusEmoji = job.Status switch
            {
                JobStatus.Completed => "✓",
                JobStatus.Failed => "✗",
                JobStatus.Cancelled => "⊘",
                _ => "?"
            };
            summary.Append($"{statusEmoji} ");

            // Task title if available (e.g., "Ch 07 review" from task description)
            if (!string.IsNullOrWhiteSpace(job.Prompt))
            {
                var title = ExtractTaskTitle(job.Prompt);
                if (!string.IsNullOrEmpty(title))
                    summary.Append($"{title}: ");
            }

            // Analyze events for key metrics
            var stats = AnalyzeEvents(events, job);

            // Build summary string
            if (stats.TurnCount > 0)
                summary.Append($"{stats.TurnCount} turn{(stats.TurnCount > 1 ? "s" : "")}");

            if (stats.FilesWritten > 0)
            {
                if (stats.TurnCount > 0) summary.Append(", ");
                summary.Append($"{stats.FilesWritten} file{(stats.FilesWritten > 1 ? "s" : "")} written");
            }

            if (stats.TasksCreated > 0)
            {
                if (summary.Length > statusEmoji.Length + 2) summary.Append(", ");
                summary.Append($"{stats.TasksCreated} task{(stats.TasksCreated > 1 ? "s" : "")} created");
            }

            if (stats.CommitsAhead > 0)
            {
                if (summary.Length > statusEmoji.Length + 2) summary.Append(", ");
                summary.Append($"{stats.CommitsAhead} commit{(stats.CommitsAhead > 1 ? "s" : "")} pushed");
            }

            // Add PR status if applicable
            if (!string.IsNullOrEmpty(job.PrUrl))
            {
                if (summary.Length > statusEmoji.Length + 2) summary.Append(", ");
                summary.Append($"PR #{job.PrId}");
            }

            // Add error message if failed
            if (job.Status == JobStatus.Failed && !string.IsNullOrWhiteSpace(job.ErrorMessage))
            {
                summary.Append($" — Error: {job.ErrorMessage}");
            }

            // Append worker summary if it exists (handoff summary)
            if (!string.IsNullOrWhiteSpace(job.ResultSummary) && !IsStructuredStatsOnly(job.ResultSummary))
            {
                summary.Append($" | {job.ResultSummary}");
            }

            return summary.ToString();
        }
        catch (Exception ex)
        {
            _logger.LogError(ex, "Failed to summarize job {JobId}", job.Id);
            return job.Status == JobStatus.Completed
                ? "✓ Job completed (summary generation failed)"
                : $"✗ Job {job.Status} (summary generation failed)";
        }
    }

    private string ExtractTaskTitle(string prompt)
    {
        // Try to extract meaningful task name from prompt
        // Example: "Task d72b1a4390df: [Part 2] Ch 07 Types Values Nullability"
        // Extracts: "Ch 07 Types Values Nullability"

        if (prompt.Contains(":"))
        {
            var parts = prompt.Split(":");
            if (parts.Length > 1)
            {
                var extracted = parts[parts.Length - 1].Trim();
                if (extracted.StartsWith("["))
                {
                    // Remove [Part X] prefix
                    var bracketEnd = extracted.IndexOf(']');
                    if (bracketEnd > 0)
                        extracted = extracted[(bracketEnd + 1)..].Trim();
                }
                return extracted.Length > 100 ? extracted[..100] : extracted;
            }
        }
        return "";
    }

    private (int TurnCount, int FilesWritten, int TasksCreated, int CommitsAhead) AnalyzeEvents(
        List<JobEvent> events, Job job)
    {
        int turns = 0, files = 0, tasks = 0, commits = 0;

        foreach (var evt in events)
        {
            if (evt.EventType == "turn_end")
                turns++;
            else if (evt.EventType == "tool_execution_end" && evt.Data?.Contains("\"toolName\":\"write\"") == true)
                files++;
            else if (evt.EventType == "orca_task_create")
                tasks++;
            else if (evt.EventType == "git.branch-pushed")
                commits++; // Could parse actual count from event data if needed
        }

        return (turns, files, tasks, commits);
    }

    private static bool IsStructuredStatsOnly(string summary)
    {
        // Check if summary is just structured stats (from worker handoff)
        // Pattern: "N commits; N files; N tasks"
        return summary.Contains("commit") && summary.Contains("file") ||
               (summary.Contains("task") && !summary.Contains("Ch ") && !summary.Contains("review"));
    }
}
