using Orchestra.Domain.Models;
using Orchestra.Orchestration.Services;
using Xunit;

namespace Orchestra.Shared.Tests;

public class JobReconcileTests
{
    [Fact]
    public void ReconcileTerminalFromEvents_completes_running_job_with_worker_completed_event()
    {
        var job = new Job
        {
            Id = "e875674a75c7",
            Status = JobStatuses.Running,
            WorkBranch = "orchestra/e875674a75c7",
            GitCommitSha = "62aa9e1",
        };
        var events = new[]
        {
            new JobEvent
            {
                EventType = "job.handoff",
                Data = """{"summary":"done","workBranch":"orchestra/e875674a75c7","commitSha":"62aa9e1"}""",
                CreatedAt = DateTime.UtcNow.AddSeconds(-2),
            },
            new JobEvent
            {
                EventType = "worker.completed",
                Data = """{"handoff":{"summary":"done","workBranch":"orchestra/e875674a75c7","commitSha":"62aa9e1"}}""",
                CreatedAt = DateTime.UtcNow.AddSeconds(-1),
            },
        };

        Assert.True(JobLifecycle.ReconcileTerminalFromEvents(job, events));
        Assert.Equal(JobStatuses.Completed, job.Status);
        Assert.NotNull(job.CompletedAt);
        Assert.Equal("done", job.ResultSummary);
    }

    [Fact]
    public void ReconcileTerminalFromEvents_skips_already_completed()
    {
        var job = new Job { Id = "j1", Status = JobStatuses.Completed };
        var events = new[] { new JobEvent { EventType = "worker.completed", Data = "{}" } };

        Assert.False(JobLifecycle.ReconcileTerminalFromEvents(job, events));
    }

    [Fact]
    public void ReconcileTerminalFromEvents_fails_on_worker_error()
    {
        var job = new Job { Id = "j1", Status = JobStatuses.Running };
        var events = new[]
        {
            new JobEvent
            {
                EventType = "worker.error",
                Data = """{"error":"Startup validation failed","phase":"startup-validation"}""",
                CreatedAt = DateTime.UtcNow,
            },
        };

        Assert.True(JobLifecycle.ReconcileTerminalFromEvents(job, events));
        Assert.Equal(JobStatuses.Failed, job.Status);
        Assert.Contains("Startup validation", job.ErrorMessage);
    }

    [Fact]
    public void ReconcileSandboxStopped_marks_active_job_failed()
    {
        var job = new Job
        {
            Id = "j1",
            Status = JobStatuses.Running,
            ContainerId = "sandbox-1",
        };

        Assert.True(JobLifecycle.ReconcileSandboxStopped(job, "Stopped"));
        Assert.Equal(JobStatuses.Failed, job.Status);
        Assert.NotNull(job.CompletedAt);
    }
}
