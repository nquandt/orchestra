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
}
