using Orchestra.Domain.Models;
using Orchestra.Orchestration.Services;
using Xunit;

namespace Orchestra.Shared.Tests;

public class ReviewFollowUpTests
{
    private static AgentTask EngineerTask() => new()
    {
        Id = "t1",
        ProjectId = "proj1",
        Title = "Build API",
        Description = "Implement the endpoint.",
        Status = TaskStatuses.InReview,
        Priority = 50,
        RoleId = "engineer",
        Mode = "auto-continue",
    };

    private static Job JobWithPr() => new()
    {
        Id = "j1",
        TaskId = "t1",
        Status = JobStatuses.Completed,
        WorkBranch = "orchestra/j1",
        Branch = "main",
        PrUrl = "https://example.com/pr/7",
        PrId = 7,
        PrProvider = "github",
    };

    [Fact]
    public void Creates_for_task_linked_pr_with_no_children()
    {
        Assert.True(ReviewFollowUp.ShouldCreate(EngineerTask(), JobWithPr(), []));
    }

    [Fact]
    public void Skips_when_job_has_no_task_link()
    {
        var job = JobWithPr();
        job.TaskId = null;
        Assert.False(ReviewFollowUp.ShouldCreate(EngineerTask(), job, []));
    }

    [Fact]
    public void Skips_when_job_has_no_pr()
    {
        var job = JobWithPr();
        job.PrId = null;
        job.PrUrl = null;
        Assert.False(ReviewFollowUp.ShouldCreate(EngineerTask(), job, []));
    }

    [Fact]
    public void Never_reviews_a_reviewer_task()
    {
        var task = EngineerTask();
        task.RoleId = RoleRegistry.ReviewerId;
        Assert.False(ReviewFollowUp.ShouldCreate(task, JobWithPr(), []));
    }

    [Fact]
    public void Never_reviews_a_loop_created_task()
    {
        var task = EngineerTask();
        task.ActorType = ActorTypes.System;
        task.ActorId = SystemActors.ReviewLoop;
        Assert.False(ReviewFollowUp.ShouldCreate(task, JobWithPr(), []));
    }

    [Fact]
    public void Skips_when_open_review_exists()
    {
        var open = new AgentTask
        {
            ParentId = "t1",
            Status = TaskStatuses.Ready,
            ActorType = ActorTypes.System,
            ActorId = SystemActors.ReviewLoop,
        };
        Assert.False(ReviewFollowUp.ShouldCreate(EngineerTask(), JobWithPr(), [open]));
    }

    [Fact]
    public void Creates_again_after_prior_review_finished()
    {
        var done = new AgentTask
        {
            ParentId = "t1",
            Status = TaskStatuses.Completed,
            ActorType = ActorTypes.System,
            ActorId = SystemActors.ReviewLoop,
        };
        Assert.True(ReviewFollowUp.ShouldCreate(EngineerTask(), JobWithPr(), [done]));
    }

    [Fact]
    public void Open_human_children_do_not_block_review()
    {
        var humanChild = new AgentTask
        {
            ParentId = "t1",
            Status = TaskStatuses.Ready,
            CreatedBy = "dashboard",
        };
        Assert.True(ReviewFollowUp.ShouldCreate(EngineerTask(), JobWithPr(), [humanChild]));
    }

    [Fact]
    public void Build_produces_reviewer_task_with_pr_context()
    {
        var task = EngineerTask();
        var job = JobWithPr();

        var review = ReviewFollowUp.Build(task, job);

        Assert.Equal(task.Id, review.ParentId);
        Assert.Equal(task.ProjectId, review.ProjectId);
        Assert.Equal(RoleRegistry.ReviewerId, review.RoleId);
        Assert.Equal(task.Priority, review.Priority);
        Assert.Equal("auto-continue", review.Mode);
        Assert.Equal(TaskStatuses.Ready, review.Status);
        Assert.Equal(ActorTypes.System, review.ActorType);
        Assert.Equal(SystemActors.ReviewLoop, review.ActorId);
        Assert.Equal(Origins.Processor, review.Origin);
        Assert.Equal("system:review-loop", review.CreatedBy);

        Assert.Contains(task.Title, review.Title);
        Assert.Contains(job.PrUrl!, review.Description);
        Assert.Contains(job.Id, review.Description);
        Assert.Contains(job.WorkBranch!, review.Description);
        Assert.Contains(job.Branch, review.Description);
        Assert.Contains(task.Description, review.Description);
    }

    [Fact]
    public void Review_task_is_auto_scheduled()
    {
        // The point of the loop: the reviewer runs without a human gate.
        var review = ReviewFollowUp.Build(EngineerTask(), JobWithPr());
        var decision = SchedulerPolicy.Decide(
            review, approved: false, hasActiveJob: false,
            globalActive: 0, projectActive: 0, new SchedulerOptions());
        Assert.Equal(ScheduleDecision.Schedule, decision);
    }

    [Fact]
    public void Reviewer_role_prompt_is_injected_into_job_prompt()
    {
        var review = ReviewFollowUp.Build(EngineerTask(), JobWithPr());
        var prompt = TaskJobService.BuildPrompt(review);

        Assert.Contains("Role: Reviewer", prompt);
        Assert.Contains("Do NOT modify, commit, or push code", prompt);
        Assert.Contains(review.Title, prompt);
    }

    [Fact]
    public void Unknown_role_falls_back_to_bare_role_line()
    {
        var task = EngineerTask();
        task.RoleId = "security-reviewer";
        var prompt = TaskJobService.BuildPrompt(task);
        Assert.Contains("Role: security-reviewer", prompt);
    }
}
