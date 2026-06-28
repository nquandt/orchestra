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

    [Fact]
    public void ShouldAutoCreatePullRequest_requires_completed_job_with_pushed_commit()
    {
        var eligible = new Job
        {
            Id = "j1",
            Status = JobStatus.Completed,
            RepoUrl = "https://github.com/org/repo",
            GitCommitSha = "abc123",
        };
        Assert.True(JobLifecycle.ShouldAutoCreatePullRequest(eligible));

        var withPr = new Job { Id = "j1", Status = JobStatus.Completed, RepoUrl = eligible.RepoUrl, GitCommitSha = "abc123", PrUrl = "https://github.com/pr/1" };
        Assert.False(JobLifecycle.ShouldAutoCreatePullRequest(withPr));

        var noSha = new Job { Id = "j1", Status = JobStatus.Completed, RepoUrl = eligible.RepoUrl };
        Assert.False(JobLifecycle.ShouldAutoCreatePullRequest(noSha));

        var running = new Job { Id = "j1", Status = JobStatus.Running, RepoUrl = eligible.RepoUrl, GitCommitSha = "abc123" };
        Assert.False(JobLifecycle.ShouldAutoCreatePullRequest(running));

        Assert.False(JobLifecycle.ShouldAutoCreatePullRequest(eligible, autoCreateEnabled: false));
    }

    [Fact]
    public void ParseHandoffPrTitle_reads_nested_handoff()
    {
        Assert.Equal("Fix login", JobLifecycle.ParseHandoffPrTitle("""
            {"handoff":{"prTitle":"Fix login","summary":"done"}}
            """));
        Assert.Null(JobLifecycle.ParseHandoffPrTitle("""{"handoff":{"summary":"done"}}"""));
    }

    [Fact]
    public void HandoffHasMergeableChanges_requires_pushed_commits_ahead_of_trunk()
    {
        Assert.True(JobLifecycle.HandoffHasMergeableChanges("""
            {"handoff":{"commitSha":"abc","commitsAheadOfTrunk":2,"hasMergeableChanges":true}}
            """));
        Assert.False(JobLifecycle.HandoffHasMergeableChanges("""
            {"handoff":{"commitSha":null,"commitsAheadOfTrunk":0,"hasMergeableChanges":false}}
            """));
        Assert.False(JobLifecycle.HandoffHasMergeableChanges("""
            {"handoff":{"summary":"no code changes"}}
            """));
    }

    [Fact]
    public void ShouldAttemptAutoPullRequest_trusts_git_commit_sha_over_pessimistic_handoff()
    {
        var job = new Job
        {
            Id = "j1",
            Status = JobStatus.Completed,
            RepoUrl = "https://github.com/org/repo",
            GitCommitSha = "abc123def",
        };
        var handoff = """
            {"handoff":{"commitSha":"abc123def","hasMergeableChanges":false,"commitsAheadOfTrunk":0}}
            """;

        Assert.True(JobLifecycle.ShouldAttemptAutoPullRequest(job, handoff));
    }

    [Fact]
    public void ShouldAttemptAutoPullRequest_requires_commit_sha_on_job_row()
    {
        var job = new Job
        {
            Id = "j1",
            Status = JobStatus.Completed,
            RepoUrl = "https://github.com/org/repo",
        };
        Assert.False(JobLifecycle.ShouldAttemptAutoPullRequest(job, """{"handoff":{"hasMergeableChanges":true}}"""));

        job.GitCommitSha = "abc";
        Assert.True(JobLifecycle.ShouldAttemptAutoPullRequest(
            job, """{"handoff":{"commitSha":"abc","hasMergeableChanges":false}}"""));
    }
}
