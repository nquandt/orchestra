using System;
using Xunit;

namespace Orchestra.Shared.Tests.Infrastructure;

/// <summary>
/// Skips the test when <c>ORCHESTRA_SKIP_DOCKER=1</c> (sandbox pre-push validation).
/// </summary>
public sealed class RequiresDockerFact : FactAttribute
{
    public RequiresDockerFact()
    {
        if (string.Equals(Environment.GetEnvironmentVariable("ORCHESTRA_SKIP_DOCKER"), "1", StringComparison.Ordinal))
        {
            Skip = "Docker tests skipped (ORCHESTRA_SKIP_DOCKER=1)";
        }
    }
}
