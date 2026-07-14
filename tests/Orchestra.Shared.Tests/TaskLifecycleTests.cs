using Orchestra.Domain.Models;
using Orchestra.Orchestration.Services;
using Xunit;

namespace Orchestra.Shared.Tests;

public class TaskLifecycleTests
{
    [Theory]
    [InlineData("auto-continue", JobStatuses.Completed, TaskStatuses.Completed)]
    [InlineData("wait-for-human", JobStatuses.Completed, TaskStatuses.WaitingHuman)]
    [InlineData("auto-continue", JobStatuses.Failed, TaskStatuses.Failed)]
    [InlineData("wait-for-human", JobStatuses.Failed, TaskStatuses.Failed)]
    [InlineData("auto-continue", JobStatuses.Cancelled, TaskStatuses.Ready)]
    public void StatusAfterJobTerminal_maps_by_mode(string mode, string jobStatus, string expected)
    {
        var job = new Job { Id = "j1", TaskId = null, GitCommitSha = null };
        Assert.Equal(expected, TaskLifecycle.StatusAfterJobTerminal(jobStatus, mode, job));
    }

    [Fact]
    public void StatusAfterJobTerminal_with_commits_and_task_link_goes_in_review()
    {
        var job = new Job { Id = "j1", TaskId = "t1", GitCommitSha = "abc123" };
        Assert.Equal(
            TaskStatuses.InReview,
            TaskLifecycle.StatusAfterJobTerminal(JobStatuses.Completed, "auto-continue", job));
    }

    [Fact]
    public void UsesPrMergedGate_requires_task_link_and_commit()
    {
        Assert.False(TaskLifecycle.UsesPrMergedGate(new Job { TaskId = "t1" }));
        Assert.False(TaskLifecycle.UsesPrMergedGate(new Job { GitCommitSha = "abc" }));
        Assert.True(TaskLifecycle.UsesPrMergedGate(new Job { TaskId = "t1", GitCommitSha = "abc" }));
    }

    [Theory]
    [InlineData(JobStatuses.Running, true)]
    [InlineData(JobStatuses.Queued, true)]
    [InlineData(JobStatuses.Completed, false)]
    [InlineData(JobStatuses.Failed, false)]
    public void IsActiveJob(string status, bool expected) =>
        Assert.Equal(expected, TaskLifecycle.IsActiveJob(status));

    [Fact]
    public void ApplyJobResultToTask_copies_summary_and_branch()
    {
        var task = new AgentTask { Id = "t1", Mode = "auto-continue" };
        var job = new Job
        {
            Id = "j1",
            Status = JobStatuses.Completed,
            ResultSummary = "Built the API",
            WorkBranch = "orchestra/j1",
            CompletedAt = DateTime.UtcNow,
        };

        TaskLifecycle.ApplyJobResultToTask(task, job);

        Assert.Equal("Built the API", task.ResultSummary);
        Assert.Equal("orchestra/j1", task.GitBranch);
        Assert.NotNull(task.CompletedAt);
    }

    [Fact]
    public void ApplyJobResultToTask_does_not_set_completed_at_for_in_review()
    {
        var task = new AgentTask { Id = "t1", Status = TaskStatuses.InReview };
        var job = new Job
        {
            Id = "j1",
            Status = JobStatuses.Completed,
            TaskId = "t1",
            GitCommitSha = "abc",
            CompletedAt = DateTime.UtcNow,
        };

        TaskLifecycle.ApplyJobResultToTask(task, job);

        Assert.Null(task.CompletedAt);
    }
}

public class TaskJobServiceTests
{
    [Fact]
    public void ValidateCanRun_blocks_active_job()
    {
        var task = new AgentTask { Id = "t1", Status = TaskStatuses.Ready };
        var active = new Job { Id = "j1", Status = JobStatuses.Running };

        var (ok, error) = TaskJobService.ValidateCanRun(task, active);

        Assert.False(ok);
        Assert.Contains("active job", error, StringComparison.OrdinalIgnoreCase);
    }

    [Fact]
    public void ValidateCanRun_blocks_in_review()
    {
        var task = new AgentTask { Id = "t1", Status = TaskStatuses.InReview };
        var (ok, error) = TaskJobService.ValidateCanRun(task, null);
        Assert.False(ok);
        Assert.Contains("PR merge", error, StringComparison.OrdinalIgnoreCase);
    }

    [Fact]
    public void ValidateCanRun_allows_ready_task()
    {
        var task = new AgentTask { Id = "t1", Status = TaskStatuses.Ready };
        var (ok, _) = TaskJobService.ValidateCanRun(task, null);
        Assert.True(ok);
    }

    [Fact]
    public void ValidateCanRun_allows_failed_retry()
    {
        var task = new AgentTask { Id = "t1", Status = TaskStatuses.Failed };
        var (ok, _) = TaskJobService.ValidateCanRun(task, null);
        Assert.True(ok);
    }

    [Fact]
    public void CreateJobFromTask_sets_task_link_and_prompt()
    {
        var task = new AgentTask
        {
            Id = "abc123",
            Title = "Build API",
            Description = "Implement endpoints",
            RoleId = "engineer",
            ProjectId = "p1",
        };
        var project = new Project
        {
            Id = "p1",
            RepoUrl = "https://github.com/org/repo",
            Branch = "main",
            DefaultModel = "gpt-4.1",
        };

        var job = TaskJobService.CreateJobFromTask(task, project);

        Assert.Equal("abc123", job.TaskId);
        Assert.Equal("p1", job.ProjectId);
        Assert.Equal("https://github.com/org/repo", job.RepoUrl);
        Assert.Equal("gpt-4.1", job.Model);
        Assert.Contains("Role: Engineer", job.Prompt);
        Assert.Contains("Build API", job.Prompt);
    }

    [Fact]
    public void CreateJobFromTask_uses_model_override_when_provided()
    {
        var task = new AgentTask { Id = "t1", Title = "Work", ProjectId = "p1" };
        var project = new Project { Id = "p1", RepoUrl = "https://github.com/org/repo", DefaultModel = "gpt-4.1" };

        var job = TaskJobService.CreateJobFromTask(task, project, "claude-sonnet");

        Assert.Equal("claude-sonnet", job.Model);
    }

    [Fact]
    public void CreateJobFromTask_reads_through_linked_repo()
    {
        var task = new AgentTask { Id = "t1", Title = "Work", ProjectId = "p1" };
        var project = new Project { Id = "p1", RepoUrl = "https://github.com/org/legacy", Branch = "main" };
        var repo = new Repo
        {
            Name = "order-service",
            Url = "https://github.com/org/order-service",
            DefaultBranch = "develop",
            CredentialName = "GitHub Org PAT",
        };

        var job = TaskJobService.CreateJobFromTask(task, project, repo: repo);

        Assert.Equal("https://github.com/org/order-service", job.RepoUrl);
        Assert.Equal("develop", job.Branch);
        Assert.Equal("GitHub Org PAT", job.CredentialName);
    }

    [Fact]
    public void CreateJobFromTask_falls_back_to_project_fields_without_repo()
    {
        var task = new AgentTask { Id = "t1", Title = "Work", ProjectId = "p1" };
        var project = new Project { Id = "p1", RepoUrl = "https://github.com/org/legacy", Branch = "main" };

        var job = TaskJobService.CreateJobFromTask(task, project);

        Assert.Equal("https://github.com/org/legacy", job.RepoUrl);
        Assert.Equal("main", job.Branch);
        Assert.Null(job.CredentialName);
    }
}
