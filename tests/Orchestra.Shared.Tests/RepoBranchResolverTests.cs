using Orchestra.Domain.Models;
using Orchestra.Orchestration.Services;
using Xunit;

namespace Orchestra.Shared.Tests;

public class RepoBranchResolverTests
{
    [Theory]
    [InlineData(null)]
    [InlineData("")]
    [InlineData("   ")]
    [InlineData("__default__")]
    public void IsDefaultBranch_treats_sentinel_and_empty_as_default(string? branch)
    {
        Assert.True(RepoBranchResolver.IsDefaultBranch(branch));
    }

    [Theory]
    [InlineData("default")]
    [InlineData("DEFAULT")]
    [InlineData("main")]
    [InlineData("master")]
    [InlineData("develop")]
    public void IsDefaultBranch_treats_explicit_names_as_non_default(string branch)
    {
        Assert.False(RepoBranchResolver.IsDefaultBranch(branch));
    }

    [Fact]
    public void DefaultBranch_constant_is_default_sentinel()
    {
        Assert.Equal("__default__", OrchestraDefaults.DefaultBranch);
        Assert.True(RepoBranchResolver.IsDefaultBranch(OrchestraDefaults.DefaultBranch));
    }
}
