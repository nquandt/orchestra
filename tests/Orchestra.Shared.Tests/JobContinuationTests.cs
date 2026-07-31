using Orchestra.Domain.Models;
using Orchestra.Orchestration.Services;
using Xunit;

namespace Orchestra.Shared.Tests;

public class JobContinuationTests
{
    private static Job CompletedJob() => new()
    {
        Id = "e3c241922e85",
        TaskId = "t1",
        RepoUrl = "https://github.com/org/repo",
        Branch = "main",
        Status = JobStatuses.Completed,
        WorkBranch = "orchestra/e3c241922e85",
        GitCommitSha = "abc123",
        PrUrl = "https://github.com/org/repo/pull/4",
        PrStatus = "open",
        ResultSummary = "Split App.css by domain",
        Prompt = "Original prompt text",
        Model = "gpt-5.4-nano",
        ProjectId = "proj1",
    };

    private static AgentTask LinkedTask() => new()
    {
        Id = "t1",
        Title = "CSS cleanup P2",
        Description = "Split App.css into feature stylesheets.",
        RoleId = "engineer",
        Status = TaskStatuses.InReview,
    };

    [Theory]
    [InlineData(JobStatuses.Completed)]
    [InlineData(JobStatuses.Failed)]
    [InlineData(JobStatuses.Cancelled)]
    public void CanContinue_terminal_autonomous_job(string status)
    {
        var job = CompletedJob();
        job.Status = status;
        var (ok, _) = JobContinuation.CanContinue(job);
        Assert.True(ok);
    }

    [Theory]
    [InlineData(JobStatuses.Running)]
    [InlineData(JobStatuses.Paused)]
    [InlineData(JobStatuses.WaitingHuman)]
    public void CannotContinue_active_job(string status)
    {
        var job = CompletedJob();
        job.Status = status;
        var (ok, error) = JobContinuation.CanContinue(job);
        Assert.False(ok);
        Assert.Contains("follow-up", error!, StringComparison.OrdinalIgnoreCase);
    }

    [Fact]
    public void CannotContinue_remote_session()
    {
        var job = CompletedJob();
        job.SessionKind = JobSessionKinds.Remote;
        var (ok, error) = JobContinuation.CanContinue(job);
        Assert.False(ok);
        Assert.Contains("attach", error!, StringComparison.OrdinalIgnoreCase);
    }

    [Fact]
    public void ResolveWorkBranch_falls_back_to_orchestra_job_id()
    {
        var job = CompletedJob();
        job.WorkBranch = null;
        Assert.Equal("orchestra/e3c241922e85", JobContinuation.ResolveWorkBranch(job));
    }

    [Fact]
    public void CreateContinuedJob_preserves_branch_and_links_task()
    {
        var source = CompletedJob();
        var continued = JobContinuation.CreateContinuedJob(
            source, "continue prompt", null, "orchestra/e3c241922e85");

        Assert.NotEqual(source.Id, continued.Id);
        Assert.Equal(source.TaskId, continued.TaskId);
        Assert.Equal("orchestra/e3c241922e85", continued.WorkBranch);
        Assert.Equal($"{JobContinuation.ContinuedFromPrefix}{source.Id}", continued.CreatedBy);
        Assert.Equal(source.RepoUrl, continued.RepoUrl);
        Assert.Equal(source.Branch, continued.Branch);
        Assert.Equal(JobStatuses.Queued, continued.Status);
        Assert.Null(continued.PrUrl);
        Assert.Null(continued.GitCommitSha);
        // Verify the structured actor fields (phase 3)
        Assert.Equal(ActorTypes.System, continued.ActorType);
        Assert.Equal(SystemActors.JobContinuation, continued.ActorId);
        Assert.Equal(source.Id, continued.TriggeredByJobId);
        Assert.Equal(Origins.Processor, continued.Origin);
    }

    [Fact]
    public void UsesPresetWorkBranch_when_continuing_on_prior_branch()
    {
        var continued = JobContinuation.CreateContinuedJob(
            CompletedJob(), "p", null, "orchestra/e3c241922e85");
        Assert.True(JobContinuation.UsesPresetWorkBranch(continued));
    }

    [Fact]
    public void UsesPresetWorkBranch_false_for_fresh_autonomous_job()
    {
        var job = new Job { Id = "newjob123abc", WorkBranch = "orchestra/newjob123abc" };
        Assert.False(JobContinuation.UsesPresetWorkBranch(job));
    }

    [Fact]
    public void BuildPrompt_includes_prior_context_and_task()
    {
        var source = CompletedJob();
        var events = new List<JobEvent>
        {
            new()
            {
                EventType = "turn_end",
                Data = "{}",
            },
            new()
            {
                EventType = "message_end",
                Data = """{"message":{"role":"assistant","content":[{"type":"text","text":"Still need to delete App.css."}]}}""",
            },
        };

        var prompt = JobContinuation.BuildPrompt(source, LinkedTask(), events, "Finish the mechanical refactor.");

        Assert.Contains(source.Id, prompt);
        Assert.Contains(source.WorkBranch!, prompt);
        Assert.Contains(source.GitCommitSha!, prompt);
        Assert.Contains(source.PrUrl!, prompt);
        Assert.Contains(source.ResultSummary!, prompt);
        Assert.Contains("Still need to delete App.css", prompt);
        Assert.Contains(LinkedTask().Title, prompt);
        Assert.Contains(LinkedTask().Description, prompt);
        Assert.Contains("Finish the mechanical refactor", prompt);
        Assert.Contains($"orca job events {source.Id}", prompt);
    }
}
