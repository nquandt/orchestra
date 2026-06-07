using Orchestra.Shared.Models;
using Orchestra.Shared.Services;
using Xunit;

namespace Orchestra.Shared.Tests;

public class JobLifecycleTests
{
    [Theory]
    [InlineData(true, JobStatus.WaitingHuman)]
    [InlineData(false, JobStatus.Paused)]
    public void StatusAfterAgentEnd_maps_needsHuman(bool needsHuman, JobStatus expected) =>
        Assert.Equal(expected, JobLifecycle.StatusAfterAgentEnd(needsHuman));

    [Fact]
    public void ParseAgentEndNeedsHuman_reads_flag()
    {
        Assert.False(JobLifecycle.ParseAgentEndNeedsHuman(null));
        Assert.False(JobLifecycle.ParseAgentEndNeedsHuman("{}"));
        Assert.True(JobLifecycle.ParseAgentEndNeedsHuman("""{"needsHuman":true}"""));
        Assert.False(JobLifecycle.ParseAgentEndNeedsHuman("""{"needsHuman":false}"""));
    }

    [Fact]
    public void ParseAgentEndAutonomousExit_reads_flag()
    {
        Assert.True(JobLifecycle.ParseAgentEndAutonomousExit("""{"autonomousExit":true}"""));
        Assert.False(JobLifecycle.ParseAgentEndAutonomousExit("""{"autonomousExit":false}"""));
    }

    [Fact]
    public void ApplyHandoff_nested_and_flat_payloads()
    {
        var job = new Job { Id = "abc123" };

        Assert.True(JobLifecycle.ApplyHandoff(job, """
            {"handoff":{"summary":"done","workBranch":"orchestra/abc123","commitSha":"deadbeef"}}
            """));
        Assert.Equal("done", job.ResultSummary);
        Assert.Equal("orchestra/abc123", job.WorkBranch);
        Assert.Equal("deadbeef", job.GitCommitSha);

        job = new Job { Id = "xyz" };
        Assert.True(JobLifecycle.ApplyHandoff(job, """
            {"summary":"flat","prDescription":"PR body"}
            """));
        Assert.Equal("flat", job.ResultSummary);
        Assert.Equal("PR body", job.PrDescription);
    }

    [Fact]
    public void ApplyGitPush_sets_branch_and_sha()
    {
        var job = new Job { Id = "j1" };
        JobLifecycle.ApplyGitPush(job, """{"branch":"orchestra/j1","commitSha":"abc"}""");
        Assert.Equal("orchestra/j1", job.WorkBranch);
        Assert.Equal("abc", job.GitCommitSha);
    }

    [Fact]
    public void HydrateGitFromEvents_uses_latest_git_branch_pushed()
    {
        var job = new Job { Id = "d9939618793a", Branch = "main" };
        var events = new[]
        {
            new JobEvent
            {
                EventType = "git.branch-pushed",
                Data = """{"branch":"orchestra/d9939618793a","commitSha":"44afdf5e473bc1f45f1d4f00951df542f9574ff6"}""",
                CreatedAt = DateTime.UtcNow,
            },
        };

        Assert.True(JobLifecycle.HydrateGitFromEvents(job, events));
        Assert.Equal("orchestra/d9939618793a", job.WorkBranch);
        Assert.Equal("44afdf5e473bc1f45f1d4f00951df542f9574ff6", job.GitCommitSha);
    }

    [Fact]
    public void HydrateGitFromEvents_falls_back_to_worker_completed_handoff()
    {
        var job = new Job { Id = "j2" };
        var events = new[]
        {
            new JobEvent
            {
                EventType = "worker.completed",
                Data = """{"handoff":{"workBranch":"orchestra/j2","commitSha":"deadbeef"}}""",
                CreatedAt = DateTime.UtcNow,
            },
        };

        Assert.True(JobLifecycle.HydrateGitFromEvents(job, events));
        Assert.Equal("orchestra/j2", job.WorkBranch);
        Assert.Equal("deadbeef", job.GitCommitSha);
    }

    [Theory]
    [InlineData(true, true, 300_000, 5_000, 86_400_000, 86_400_000)]
    [InlineData(true, false, 300_000, 5_000, 86_400_000, 5_000)]
    [InlineData(false, false, 300_000, 5_000, 86_400_000, 300_000)]
    public void ResolveIdleTimeoutMs_prefers_human_then_autonomous(
        bool autonomous, bool needsHuman,
        int interactive, int autonomousIdle, int waitingHuman,
        int expected) =>
        Assert.Equal(expected, JobLifecycle.ResolveIdleTimeoutMs(
            autonomous, needsHuman, interactive, autonomousIdle, waitingHuman));

    [Fact]
    public void Autonomous_turn_without_human_should_reach_completed_quickly()
    {
        // Document the intended lifecycle: agent_end → Paused briefly → worker.completed → Completed
        var afterTurn = JobLifecycle.StatusAfterAgentEnd(needsHuman: false);
        Assert.Equal(JobStatus.Paused, afterTurn);

        var idleMs = JobLifecycle.ResolveIdleTimeoutMs(
            autonomous: true, needsHuman: false,
            interactiveIdleMs: 300_000, autonomousIdleMs: 5_000, waitingHumanMs: 86_400_000);
        Assert.True(idleMs < 60_000, "Autonomous jobs should not sit Paused for minutes");
    }
}
