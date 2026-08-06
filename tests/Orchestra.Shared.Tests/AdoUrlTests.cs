using Orchestra.Orchestration.Services;
using Xunit;

namespace Orchestra.Shared.Tests;

public class AdoUrlTests
{
    // Regression: repo URLs are stored in the encoded form the ADO web UI hands out, so the
    // project segment parsed back out already contains "%20". Escaping it again produced
    // "%2520", every ADO API call 404'd, branch discovery silently fell back to the project
    // row's stale branch, and every job against the repo died in the sandbox with
    // "repository preparation failed — cannot run agent without git".
    [Fact]
    public void Already_encoded_segment_is_not_double_encoded()
    {
        var url = AdoUrl.RepositoryApiBase(
            "MilwaukeeToolAppDev",
            "Augmented%20Engineering%20Community%20of%20Practice",
            "ai-workshop");

        Assert.DoesNotContain("%2520", url);
        Assert.Equal(
            "https://dev.azure.com/MilwaukeeToolAppDev/Augmented%20Engineering%20Community%20of%20Practice/_apis/git/repositories/ai-workshop",
            url);
    }

    [Fact]
    public void Raw_spaces_are_encoded()
    {
        var url = AdoUrl.RepositoryApiBase(
            "MilwaukeeToolAppDev",
            "Augmented Engineering Community of Practice",
            "ai-workshop");

        Assert.Equal(
            "https://dev.azure.com/MilwaukeeToolAppDev/Augmented%20Engineering%20Community%20of%20Practice/_apis/git/repositories/ai-workshop",
            url);
    }

    // The two spellings a user can paste must reach the same project, or which form they
    // happened to copy decides whether their jobs run.
    [Fact]
    public void Encoded_and_raw_spellings_agree()
    {
        Assert.Equal(
            AdoUrl.RepositoryApiBase("org", "A%20B", "repo"),
            AdoUrl.RepositoryApiBase("org", "A B", "repo"));
    }

    [Fact]
    public void Encoding_is_idempotent()
    {
        var once = AdoUrl.EncodeSegment("Augmented Engineering");
        Assert.Equal(once, AdoUrl.EncodeSegment(once));
    }

    [Fact]
    public void Segments_without_special_characters_are_unchanged()
    {
        Assert.Equal(
            "https://dev.azure.com/org/project/_apis/git/repositories/repo",
            AdoUrl.RepositoryApiBase("org", "project", "repo"));
    }
}
