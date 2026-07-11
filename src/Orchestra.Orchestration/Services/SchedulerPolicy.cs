using Orchestra.Domain.Models;

namespace Orchestra.Orchestration.Services;

/// <summary>Scheduler configuration. Bind from the "Scheduler" config section.</summary>
public class SchedulerOptions
{
    public bool Enabled { get; set; } = true;

    /// <summary>Hard ceiling on active jobs across all projects.</summary>
    public int GlobalMaxConcurrentJobs { get; set; } = 20;

    /// <summary>Active-job ceiling per project.</summary>
    public int ProjectMaxConcurrentJobs { get; set; } = 5;

    /// <summary>Re-enqueue delay when a cap defers a ready task.</summary>
    public int RetryDelaySeconds { get; set; } = 60;
}

public enum ScheduleDecision
{
    /// <summary>Provision a job for the task now.</summary>
    Schedule,

    /// <summary>A concurrency cap is hit — retry later, task stays Ready.</summary>
    Defer,

    /// <summary>Task is not auto-schedulable (status, mode, project) — drop the request.</summary>
    Skip,
}

/// <summary>
/// Pure gating rules for the event-driven scheduler
/// (spec/limits-and-concurrency.md "Scheduler gating").
/// </summary>
public static class SchedulerPolicy
{
    /// <summary>
    /// Mode gate: auto-continue tasks schedule on their own; wait-for-human tasks
    /// only via explicit approval (approve endpoint sets <paramref name="approved"/>).
    /// </summary>
    public static bool ModeAllowsAutoRun(AgentTask task, bool approved) =>
        approved || task.Mode.Equals("auto-continue", StringComparison.OrdinalIgnoreCase);

    public static ScheduleDecision Decide(
        AgentTask task,
        bool approved,
        bool hasActiveJob,
        int globalActive,
        int projectActive,
        SchedulerOptions options)
    {
        if (!options.Enabled) return ScheduleDecision.Skip;
        if (!TaskStatuses.Is(task.Status, TaskStatuses.Ready)) return ScheduleDecision.Skip;
        if (!ModeAllowsAutoRun(task, approved)) return ScheduleDecision.Skip;
        if (RootProject.IsRoot(task.ProjectId)) return ScheduleDecision.Skip;
        if (hasActiveJob) return ScheduleDecision.Skip;

        if (globalActive >= options.GlobalMaxConcurrentJobs) return ScheduleDecision.Defer;
        if (projectActive >= options.ProjectMaxConcurrentJobs) return ScheduleDecision.Defer;

        return ScheduleDecision.Schedule;
    }
}
