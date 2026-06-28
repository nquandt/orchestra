using Orchestra.Shared.Models;
using Orchestra.Shared.Services;
using Xunit;

namespace Orchestra.Shared.Tests;

public class PrIdentityTests
{
    [Fact]
    public void HydrateFromUrl_parses_github_pull_number()
    {
        var job = new Job
        {
            PrUrl = "https://github.com/nquandt/orchestra/pull/8",
            RepoUrl = "https://github.com/nquandt/orchestra",
        };

        Assert.True(PrIdentity.HydrateFromUrl(job));
        Assert.Equal(8, job.PrId);
        Assert.Equal("github", job.PrProvider);
    }

    [Fact]
    public void ShouldCheckPrForTask_includes_assigned_with_completed_job_pr()
    {
        var task = new AgentTask { Id = "t1", Status = Models.TaskStatus.Assigned, AssignedJobId = "j1" };
        var job = new Job
        {
            Id = "j1",
            Status = JobStatus.Completed,
            PrUrl = "https://github.com/nquandt/orchestra/pull/8",
        };

        Assert.True(TaskPrRefreshService.ShouldCheckPrForTask(task, job));
    }
}
