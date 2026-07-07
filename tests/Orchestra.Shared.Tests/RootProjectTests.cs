using Orchestra.Domain.Models;
using Xunit;

namespace Orchestra.Shared.Tests;

public class RootProjectTests
{
    [Theory]
    [InlineData(null)]
    [InlineData("")]
    [InlineData("   ")]
    public void Resolve_uses_root_when_missing(string? input)
    {
        Assert.Equal(RootProject.Id, RootProject.Resolve(input));
    }

    [Fact]
    public void Resolve_preserves_explicit_project()
    {
        Assert.Equal("abc123", RootProject.Resolve("abc123"));
    }

    [Theory]
    [InlineData(null, true)]
    [InlineData("", true)]
    [InlineData(RootProject.Id, true)]
    [InlineData("proj-1", false)]
    public void IsRoot_detects_root_project(string? input, bool expected)
    {
        Assert.Equal(expected, RootProject.IsRoot(input));
    }
}
