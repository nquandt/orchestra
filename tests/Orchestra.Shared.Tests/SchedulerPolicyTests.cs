using Orchestra.Domain.Models;
using Orchestra.Orchestration.Services;
using Xunit;

namespace Orchestra.Shared.Tests;

public class SchedulerPolicyTests
{
    private static AgentTask ReadyTask(string mode = "auto-continue", string projectId = "proj1") => new()
    {
        Id = "t1",
        ProjectId = projectId,
        Status = TaskStatuses.Ready,
        Mode = mode,
    };

    private static readonly SchedulerOptions Defaults = new();

    [Fact]
    public void Ready_auto_continue_task_schedules()
    {
        var decision = SchedulerPolicy.Decide(
            ReadyTask(), approved: false, hasActiveJob: false,
            globalActive: 0, projectActive: 0, Defaults);
        Assert.Equal(ScheduleDecision.Schedule, decision);
    }

    [Theory]
    [InlineData(TaskStatuses.Pending)]
    [InlineData(TaskStatuses.Assigned)]
    [InlineData(TaskStatuses.WaitingHuman)]
    [InlineData(TaskStatuses.InReview)]
    [InlineData(TaskStatuses.Completed)]
    [InlineData(TaskStatuses.Failed)]
    [InlineData(TaskStatuses.Cancelled)]
    public void Non_ready_statuses_skip(string status)
    {
        var task = ReadyTask();
        task.Status = status;
        Assert.Equal(ScheduleDecision.Skip, SchedulerPolicy.Decide(
            task, approved: false, hasActiveJob: false, 0, 0, Defaults));
    }

    [Fact]
    public void Wait_for_human_task_skips_unless_approved()
    {
        var task = ReadyTask(mode: "wait-for-human");
        Assert.Equal(ScheduleDecision.Skip, SchedulerPolicy.Decide(
            task, approved: false, hasActiveJob: false, 0, 0, Defaults));
        Assert.Equal(ScheduleDecision.Schedule, SchedulerPolicy.Decide(
            task, approved: true, hasActiveJob: false, 0, 0, Defaults));
    }

    [Fact]
    public void Unscoped_root_project_task_skips()
    {
        var task = ReadyTask(projectId: RootProject.Id);
        Assert.Equal(ScheduleDecision.Skip, SchedulerPolicy.Decide(
            task, approved: true, hasActiveJob: false, 0, 0, Defaults));
    }

    [Fact]
    public void Existing_active_job_skips()
    {
        Assert.Equal(ScheduleDecision.Skip, SchedulerPolicy.Decide(
            ReadyTask(), approved: false, hasActiveJob: true, 0, 0, Defaults));
    }

    [Fact]
    public void Global_cap_defers()
    {
        Assert.Equal(ScheduleDecision.Defer, SchedulerPolicy.Decide(
            ReadyTask(), approved: false, hasActiveJob: false,
            globalActive: Defaults.GlobalMaxConcurrentJobs, projectActive: 0, Defaults));
    }

    [Fact]
    public void Project_cap_defers()
    {
        Assert.Equal(ScheduleDecision.Defer, SchedulerPolicy.Decide(
            ReadyTask(), approved: false, hasActiveJob: false,
            globalActive: 0, projectActive: Defaults.ProjectMaxConcurrentJobs, Defaults));
    }

    [Fact]
    public void Under_caps_schedules()
    {
        Assert.Equal(ScheduleDecision.Schedule, SchedulerPolicy.Decide(
            ReadyTask(), approved: false, hasActiveJob: false,
            globalActive: Defaults.GlobalMaxConcurrentJobs - 1,
            projectActive: Defaults.ProjectMaxConcurrentJobs - 1, Defaults));
    }

    [Fact]
    public void Disabled_scheduler_skips_everything()
    {
        var options = new SchedulerOptions { Enabled = false };
        Assert.Equal(ScheduleDecision.Skip, SchedulerPolicy.Decide(
            ReadyTask(), approved: true, hasActiveJob: false, 0, 0, options));
    }
}
