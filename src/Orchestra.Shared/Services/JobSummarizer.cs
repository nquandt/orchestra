using System.Text;
using Microsoft.Extensions.Logging;
using Orchestra.Shared.Data;
using Orchestra.Shared.Models;

namespace Orchestra.Shared.Services;

/// <summary>
/// Generates comprehensive summaries of completed job runs by analyzing structured event data and task metadata.
/// Uses database records (tasks, events) instead of text parsing for accuracy.
/// </summary>
public class JobSummarizer
{
    private readonly JobEventRepository _events;
    private readonly TaskRepository _tasks;
    private readonly ILogger<JobSummarizer> _logger;

    public JobSummarizer(JobEventRepository events, TaskRepository tasks, ILogger<JobSummarizer> logger)
    {
        _events = events;
        _tasks = tasks;
        _logger = logger;
    }

    /// <summary>
    /// Generates a comprehensive summary for a completed job based on structured task data and events.
    /// Format: "✓ [TASK_TITLE] [N turns] [Key actions: files, tasks, commits]"
    /// Example: "✓ Ch 07 Types Values Nullability: 5 turns, 3 files written, 1 task created, 1 commit pushed"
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

            // Status indicator
            var statusEmoji = job.Status switch
            {
                JobStatus.Completed => "✓",
                JobStatus.Failed => "✗",
                JobStatus.Cancelled => "⊘",
                _ => "?"
            };
            summary.Append($"{statusEmoji} ");

            // Get task title from database (structured, not parsed from text)
            var taskTitle = "";
            if (!string.IsNullOrEmpty(job.TaskId))
            {
                try
                {
                    var task = await _tasks.GetByIdAsync(job.TaskId);
                    taskTitle = task?.Title ?? "";
                }
                catch (Exception ex)
                {
                    _logger.LogWarning(ex, "Failed to load task {TaskId} for summary", job.TaskId);
                }
            }

            if (!string.IsNullOrEmpty(taskTitle))
                summary.Append($"{taskTitle}: ");

            // Analyze events for key metrics (all structured event data, no text parsing)
            var stats = AnalyzeEvents(events, job);

            // Build summary string from structured stats
            var parts = new List<string>();
            
            if (stats.TurnCount > 0)
                parts.Add($"{stats.TurnCount} turn{(stats.TurnCount > 1 ? "s" : "")}");

            if (stats.FilesWritten > 0)
                parts.Add($"{stats.FilesWritten} file{(stats.FilesWritten > 1 ? "s" : "")} written");

            if (stats.TasksCreated > 0)
                parts.Add($"{stats.TasksCreated} task{(stats.TasksCreated > 1 ? "s" : "")} created");

            if (stats.CommitsPushed > 0)
                parts.Add($"{stats.CommitsPushed} commit{(stats.CommitsPushed > 1 ? "s" : "")} pushed");

            summary.Append(string.Join(", ", parts));

            // Add PR status if applicable
            if (!string.IsNullOrEmpty(job.PrUrl))
                summary.Append($" (PR #{job.PrId})");

            // Add error message if failed
            if (job.Status == JobStatus.Failed && !string.IsNullOrWhiteSpace(job.ErrorMessage))
                summary.Append($" — {job.ErrorMessage}");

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
