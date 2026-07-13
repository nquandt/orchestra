using Orchestra.Domain.Models;
using Orchestra.Orchestration.Services;
using Xunit;

namespace Orchestra.Shared.Tests;

public class JobLifecycleTests
{
    [Theory]
    [InlineData(true, JobStatuses.WaitingHuman)]
    [InlineData(false, JobStatuses.Paused)]
    public void StatusAfterAgentEnd_maps_needsHuman(bool needsHuman, string expected) =>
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
        Assert.Equal(JobStatuses.Paused, afterTurn);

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
            Status = JobStatuses.Completed,
            RepoUrl = "https://github.com/org/repo",
            GitCommitSha = "abc123",
        };
        Assert.True(JobLifecycle.ShouldAutoCreatePullRequest(eligible));

        var withPr = new Job { Id = "j1", Status = JobStatuses.Completed, RepoUrl = eligible.RepoUrl, GitCommitSha = "abc123", PrUrl = "https://github.com/pr/1" };
        Assert.False(JobLifecycle.ShouldAutoCreatePullRequest(withPr));

        var noSha = new Job { Id = "j1", Status = JobStatuses.Completed, RepoUrl = eligible.RepoUrl };
        Assert.False(JobLifecycle.ShouldAutoCreatePullRequest(noSha));

        var running = new Job { Id = "j1", Status = JobStatuses.Running, RepoUrl = eligible.RepoUrl, GitCommitSha = "abc123" };
        Assert.False(JobLifecycle.ShouldAutoCreatePullRequest(running));

        Assert.False(JobLifecycle.ShouldAutoCreatePullRequest(eligible, autoCreateEnabled: false));

        // Remote interactive sessions never auto-PR — the user opens one via /pr.
        var remote = new Job { Id = "j1", Status = JobStatuses.Completed, RepoUrl = eligible.RepoUrl, GitCommitSha = "abc123", SessionKind = JobSessionKinds.Remote };
        Assert.False(JobLifecycle.ShouldAutoCreatePullRequest(remote));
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
    public void ParseTaskTitleFromPrompt_skips_role_line_and_reads_task_title()
    {
        var prompt = """
            Role: engineer
            Task abc123: Fix chapter heading slugs in Chapter Zero Strand B
            Do the work.
            """;
        Assert.Equal(
            "Fix chapter heading slugs in Chapter Zero Strand B",
            JobLifecycle.ParseTaskTitleFromPrompt(prompt));
    }

    [Fact]
    public void ParseTaskTitleFromPrompt_uses_first_non_role_line_for_ad_hoc_jobs()
    {
        Assert.Equal("Add health check endpoint", JobLifecycle.ParseTaskTitleFromPrompt("""
            Add health check endpoint
            Wire it into Program.cs
            """));
    }

    [Fact]
    public void ParseHandoffCommitSubject_strips_sha_and_orchestra_tag()
    {
        var handoff = """
            {"handoff":{"commitLog":"16b784e [orchestra:3725100c9736] Fix chapter headings\nabc1234 Second commit"}}
            """;
        Assert.Equal("Fix chapter headings", JobLifecycle.ParseHandoffCommitSubject(handoff));
    }

    [Fact]
    public void ResolvePrTitle_prefers_handoff_then_task_then_prompt_not_role()
    {
        var job = new Job
        {
            Id = "3725100c9736",
            Prompt = """
                Role: engineer
                Task t1: Fix chapter heading slugs
                """,
        };

        Assert.Equal("Agent title", JobLifecycle.ResolvePrTitle(job,
            """{"handoff":{"prTitle":"Agent title"}}""", "Task board title"));

        Assert.Equal("Task board title", JobLifecycle.ResolvePrTitle(job, handoffData: null, "Task board title"));

        Assert.Equal("Fix chapter heading slugs", JobLifecycle.ResolvePrTitle(job));

        Assert.Equal("From commit", JobLifecycle.ResolvePrTitle(
            new Job { Id = "j2", Prompt = "Role: engineer" },
            """{"handoff":{"commitLog":"abc1234 From commit"}}"""));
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
            Status = JobStatuses.Completed,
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
            Status = JobStatuses.Completed,
            RepoUrl = "https://github.com/org/repo",
        };
        Assert.False(JobLifecycle.ShouldAttemptAutoPullRequest(job, """{"handoff":{"hasMergeableChanges":true}}"""));

        job.GitCommitSha = "abc";
        Assert.True(JobLifecycle.ShouldAttemptAutoPullRequest(
            job, """{"handoff":{"commitSha":"abc","hasMergeableChanges":false}}"""));
    }

    [Fact]
    public void ResolveTerminalStatusFromWorkerCompleted_respects_handoff_success()
    {
        var (ok, err) = JobLifecycle.ResolveTerminalStatusFromWorkerCompleted("""
            {"handoff":{"success":true,"exitReason":"worker exit"}}
            """);
        Assert.Equal(JobStatuses.Completed, ok);
        Assert.Null(err);

        var (failed, reason) = JobLifecycle.ResolveTerminalStatusFromWorkerCompleted("""
            {"handoff":{"success":false,"exitReason":"worker hard timeout"}}
            """);
        Assert.Equal(JobStatuses.Failed, failed);
        Assert.Equal("worker hard timeout", reason);
    }

    [Fact]
    public void AnalyzeOutcome_marks_hard_timeout_as_failed_even_when_job_completed()
    {
        var job = new Job { Id = "62c86bd749e6", Status = JobStatuses.Completed };
        var events = new[]
        {
            new JobEvent
            {
                EventType = "git.no-changes",
                Data = """{"reason":"worker hard timeout","branch":"orchestra/62c86bd749e6"}""",
            },
            new JobEvent
            {
                EventType = "worker.completed",
                Data = """{"handoff":{"summary":"partial","success":false,"exitReason":"worker hard timeout"}}""",
            },
        };

        var outcome = JobLifecycle.AnalyzeOutcome(job, events);
        Assert.False(outcome.Succeeded);
        Assert.True(outcome.HardTimeout);
        Assert.Contains("hard timeout", JobLifecycle.FormatOutcomeNotes(outcome));
    }

    [Fact]
    public void ReconcileTerminalFromEvents_fails_on_unsuccessful_handoff()
    {
        var job = new Job { Id = "j3", Status = JobStatuses.Running };
        var events = new[]
        {
            new JobEvent
            {
                EventType = "worker.completed",
                Data = """{"handoff":{"success":false,"exitReason":"worker hard timeout","summary":"timed out"}}""",
                CreatedAt = DateTime.UtcNow,
            },
        };

        Assert.True(JobLifecycle.ReconcileTerminalFromEvents(job, events));
        Assert.Equal(JobStatuses.Failed, job.Status);
        Assert.Equal("worker hard timeout", job.ErrorMessage);
    }


    [Fact]
    public void StatusAfterJobTerminal_maps_cancelled_to_ready()
    {
        var job = new Job { Id = "j1", TaskId = "t1", GitCommitSha = null };
        Assert.Equal(TaskStatuses.Ready, TaskLifecycle.StatusAfterJobTerminal(JobStatuses.Cancelled, "auto-continue", job));
    }
}
