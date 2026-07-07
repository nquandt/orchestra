using Orchestra.Domain.Models;
using Orchestra.Orchestration.Services;
using Xunit;

namespace Orchestra.Shared.Tests;

public class JobDiagnosticsTests
{
    [Fact]
    public void Analyze_flags_handoff_false_with_pushed_sha()
    {
        var job = new Job
        {
            Id = "d4980e127dae",
            Status = JobStatuses.Completed,
            RepoUrl = "https://github.com/org/repo",
            GitCommitSha = "abc123",
            WorkBranch = "orchestra/d4980e127dae",
        };
        var events = new[]
        {
            new JobEvent
            {
                Id = "e1",
                JobId = job.Id,
                EventType = "git.branch-pushed",
                Data = """{"commitSha":"abc123"}""",
                CreatedAt = DateTime.UtcNow.AddMinutes(-2),
            },
            new JobEvent
            {
                Id = "e2",
                JobId = job.Id,
                EventType = "worker.completed",
                Data = """{"handoff":{"commitSha":"abc123","hasMergeableChanges":false,"commitsAheadOfTrunk":0}}""",
                CreatedAt = DateTime.UtcNow,
            },
        };

        var diag = JobDiagnostics.Analyze(job, events);

        Assert.Equal(1, diag.GitBranchPushedCount);
        Assert.False(diag.HandoffHasMergeableChanges);
        Assert.Contains("handoff_has_mergeable_changes_false", diag.AutoPrBlockers);
        Assert.True(diag.WouldAutoCreatePr); // fixed gate trusts GitCommitSha
    }

    [Fact]
    public void Analyze_reports_pr_failed()
    {
        var job = new Job
        {
            Id = "j1",
            Status = JobStatuses.Completed,
            RepoUrl = "https://github.com/org/repo",
            GitCommitSha = "abc",
        };
        var events = new[]
        {
            new JobEvent
            {
                Id = "e1",
                JobId = job.Id,
                EventType = "pr.failed",
                Data = """{"error":"GitHub PR create failed"}""",
                CreatedAt = DateTime.UtcNow,
            },
        };

        var diag = JobDiagnostics.Analyze(job, events);

        Assert.Contains("pr_create_failed", diag.AutoPrBlockers);
        Assert.False(diag.WouldAutoCreatePr);
        Assert.Equal("GitHub PR create failed", diag.PrFailedError);
    }
}
