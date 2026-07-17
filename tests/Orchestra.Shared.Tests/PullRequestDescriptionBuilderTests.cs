using Orchestra.Domain.Models;
using Orchestra.Orchestration.Services;
using Xunit;

namespace Orchestra.Shared.Tests;

public class PullRequestDescriptionBuilderTests
{
    [Fact]
    public void IsRichBody_detects_structured_handoff()
    {
        Assert.True(PullRequestDescriptionBuilder.IsRichBody("""
            ## Summary
            Added retry logic.

            ## What changed
            - Modified `src/foo.ts`
            """));
    }

    [Fact]
    public void IsActivityOnlySummary_detects_mechanical_stats()
    {
        Assert.True(PullRequestDescriptionBuilder.IsActivityOnlySummary(
            "1 commit pushed to orchestra/6cd704f3880e"));
        Assert.False(PullRequestDescriptionBuilder.IsActivityOnlySummary(
            "Added retry logic to validation gate"));
    }

    [Fact]
    public void Compose_uses_rich_body_without_extra_summary_wrapper()
    {
        var job = new Job
        {
            Id = "6cd704f3880e",
            Branch = "main",
            GitCommitSha = "238160a22e597cef035053fd62699c927cfbd8a4",
            PrDescription = """
                ## Summary
                Added retry logic to the worker validation gate.

                ## What changed
                - Modified `src/Orchestra.Worker/src/validation-retry.ts`

                ## Test plan
                - [ ] Run worker tests
                """,
        };

        var body = PullRequestDescriptionBuilder.Compose(job, "orchestra/6cd704f3880e", "https://orchestra.example");

        Assert.Contains("Added retry logic to the worker validation gate", body);
        Assert.Contains("## What changed", body);
        Assert.DoesNotContain("## Summary\n            ## Summary", body);
        Assert.Contains("**Branch:** `orchestra/6cd704f3880e` → `main`", body);
        Assert.Contains("Created by [Orchestra]", body);
    }

    [Fact]
    public void Compose_wraps_thin_activity_summary_in_template()
    {
        var job = new Job
        {
            Id = "6cd704f3880e",
            Branch = "main",
            GitCommitSha = "238160a",
            ResultSummary = "1 commit pushed to orchestra/6cd704f3880e",
        };

        var body = PullRequestDescriptionBuilder.Compose(job, "orchestra/6cd704f3880e", "https://orchestra.example");

        Assert.Contains("## Summary", body);
        Assert.Contains("1 commit pushed to orchestra/6cd704f3880e", body);
        Assert.Contains("## Branch", body);
        Assert.Contains("## Commit", body);
    }
}
