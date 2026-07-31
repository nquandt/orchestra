using Orchestra.Domain.Models;
using Orchestra.Orchestration.Services;
using Xunit;

namespace Orchestra.Shared.Tests;

public class FailureFollowUpTests
{
    private static AgentTask FailedTask() => new()
    {
        Id = "t1",
        ProjectId = "proj1",
        Title = "Build API",
        Description = "Implement the endpoint.",
        Status = TaskStatuses.Failed,
        Priority = 50,
        RoleId = "engineer",
        Mode = "auto-continue",
    };

    private static Job FailedJob() => new()
    {
        Id = "j1",
        TaskId = "t1",
        Status = JobStatuses.Failed,
        ErrorMessage = "pi exited with code 1",
        WorkBranch = "orchestra/j1",
    };

    [Fact]
    public void Creates_for_failed_task_with_no_children()
    {
        Assert.True(FailureFollowUp.ShouldCreate(FailedTask(), FailedJob(), []));
    }

    [Fact]
    public void Skips_when_job_has_no_task_link()
    {
        var job = FailedJob();
        job.TaskId = null;
        Assert.False(FailureFollowUp.ShouldCreate(FailedTask(), job, []));
    }

    [Theory]
    [InlineData(TaskStatuses.Ready)]
    [InlineData(TaskStatuses.Assigned)]
    [InlineData(TaskStatuses.Completed)]
    [InlineData(TaskStatuses.InReview)]
    public void Skips_when_task_not_failed(string status)
    {
        var task = FailedTask();
        task.Status = status;
        Assert.False(FailureFollowUp.ShouldCreate(task, FailedJob(), []));
    }

    [Fact]
    public void Skips_when_open_follow_up_exists()
    {
        var open = new AgentTask
        {
            ParentId = "t1",
            Status = TaskStatuses.Ready,
            ActorType = ActorTypes.System,
            ActorId = SystemActors.FailureLoop,
        };
        Assert.False(FailureFollowUp.ShouldCreate(FailedTask(), FailedJob(), [open]));
    }

    [Fact]
    public void Creates_again_after_prior_follow_up_finished()
    {
        var done = new AgentTask
        {
            ParentId = "t1",
            Status = TaskStatuses.Failed,
            ActorType = ActorTypes.System,
            ActorId = SystemActors.FailureLoop,
        };
        Assert.True(FailureFollowUp.ShouldCreate(FailedTask(), FailedJob(), [done]));
    }

    [Fact]
    public void Open_human_children_do_not_block_follow_up()
    {
        var humanChild = new AgentTask
        {
            ParentId = "t1",
            Status = TaskStatuses.Ready,
            CreatedBy = "dashboard",
        };
        Assert.True(FailureFollowUp.ShouldCreate(FailedTask(), FailedJob(), [humanChild]));
    }

    [Fact]
    public void Build_produces_human_gated_child_with_context()
    {
        var task = FailedTask();
        var job = FailedJob();
        job.ResultSummary = "Tests failed on CI.";
        job.PrUrl = "https://example.com/pr/7";
        job.PrStatus = "closed";

        var followUp = FailureFollowUp.Build(task, job);

        Assert.Equal(task.Id, followUp.ParentId);
        Assert.Equal(task.ProjectId, followUp.ProjectId);
        Assert.Equal(task.RoleId, followUp.RoleId);
        Assert.Equal(task.Priority, followUp.Priority);
        Assert.Equal("wait-for-human", followUp.Mode);
        Assert.Equal(TaskStatuses.Ready, followUp.Status);
        Assert.Equal(ActorTypes.System, followUp.ActorType);
        Assert.Equal(SystemActors.FailureLoop, followUp.ActorId);
        Assert.Equal(Origins.Processor, followUp.Origin);
        Assert.Equal("system:failure-loop", followUp.CreatedBy);

        Assert.Contains(task.Title, followUp.Title);
        Assert.Contains(job.Id, followUp.Description);
        Assert.Contains(job.ErrorMessage!, followUp.Description);
        Assert.Contains(job.ResultSummary!, followUp.Description);
        Assert.Contains(job.PrUrl!, followUp.Description);
        Assert.Contains(task.Description, followUp.Description);
    }

    [Fact]
    public void Follow_up_is_never_auto_scheduled()
    {
        // The safety property the design hinges on: a failure follow-up must not
        // trigger a sandbox without a human. SchedulerPolicy skips wait-for-human.
        var followUp = FailureFollowUp.Build(FailedTask(), FailedJob());
        var decision = SchedulerPolicy.Decide(
            followUp, approved: false, hasActiveJob: false,
            globalActive: 0, projectActive: 0, new SchedulerOptions());
        Assert.Equal(ScheduleDecision.Skip, decision);
    }
}
