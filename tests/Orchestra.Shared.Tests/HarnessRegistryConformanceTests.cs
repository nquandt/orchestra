using System.Text.RegularExpressions;
using Orchestra.Domain.Models;
using Xunit;

namespace Orchestra.Shared.Tests;

/// <summary>
/// The .NET harness catalog and the TypeScript worker registry must agree.
///
/// <para>They are two lists of the same thing in two languages, and nothing else connects them: the
/// C# one is what <c>GET /api/harnesses</c> advertises to the create-page picker, the TypeScript one
/// is what the worker can actually start. Drift is silent and presents as a picker offering an agent
/// that fails the moment a job reaches the sandbox — a UI that promises a capability the backend does
/// not have, which is the worst version of this to debug because the failure is a job away from the
/// mistake.</para>
///
/// <para>The TypeScript file is the authority; this test reads it rather than restating it.</para>
/// </summary>
public class HarnessRegistryConformanceTests
{
    private static string RegistryPath()
    {
        var dir = new DirectoryInfo(AppContext.BaseDirectory);
        while (dir is not null && !File.Exists(Path.Combine(dir.FullName, "Orchestra.slnx")))
            dir = dir.Parent;

        Assert.NotNull(dir);
        return Path.Combine(dir!.FullName, "src", "Orchestra.Harness", "src", "harness-registry.ts");
    }

    /// <summary>Every `id: "..."` on a HarnessSpec constant in the worker registry.</summary>
    private static string[] TypeScriptHarnessIds()
    {
        var source = File.ReadAllText(RegistryPath());
        return Regex.Matches(source, @"^\s*id:\s*""([^""]+)"",", RegexOptions.Multiline)
            .Select(m => m.Groups[1].Value)
            .Distinct()
            .OrderBy(id => id, StringComparer.Ordinal)
            .ToArray();
    }

    [Fact]
    public void CatalogMatchesWorkerRegistry()
    {
        var typescript = TypeScriptHarnessIds();

        // Guard against the regex silently matching nothing and this whole test passing
        // vacuously — which would leave the drift it exists to catch completely unguarded.
        Assert.NotEmpty(typescript);

        var dotnet = HarnessCatalog.All
            .Select(h => h.Id)
            .OrderBy(id => id, StringComparer.Ordinal)
            .ToArray();

        Assert.Equal(typescript, dotnet);
    }

    [Fact]
    public void DefaultHarnessIsAdvertisedAndMatchesTheWorker()
    {
        // A Jobs row with NULL Harness runs whatever this constant names — deliberately, so the
        // default can move without a backfill. What must hold is that the API advertises the same
        // id the worker will actually pick, or the picker's "default" marks an agent the sandbox
        // does not run.
        Assert.Equal("orca-acp", HarnessCatalog.DefaultId);
        Assert.Contains(HarnessCatalog.All, h => h.Id == HarnessCatalog.DefaultId);

        var source = File.ReadAllText(RegistryPath());
        // `defaultHarnessId` falls through to ORCA_ACP_HARNESS.id for a worker runtime.
        Assert.Matches(@"return\s+override\s+\|\|\s+ORCA_ACP_HARNESS\.id;", source);
    }

    [Fact]
    public void TheInProcessHarnessIsStillOffered()
    {
        // Not deprecated, and not removable: it is the local TUI's default and the reference
        // implementation the ACP parity gate diffs against. Delete it and the gate has nothing to
        // compare to.
        Assert.Contains(HarnessCatalog.All, h => h.Id == HarnessCatalog.InProcessId);
        Assert.NotEqual(HarnessCatalog.InProcessId, HarnessCatalog.DefaultId);
    }

    [Fact]
    public void NullAndBlankHarnessAreKnown()
    {
        // Both mean "the default". A validator that rejected them would fail every job created
        // before this column existed.
        Assert.True(HarnessCatalog.IsKnown(null));
        Assert.True(HarnessCatalog.IsKnown(""));
        Assert.True(HarnessCatalog.IsKnown("   "));
    }

    [Fact]
    public void AgentModeNormalizationIsAClosedSet()
    {
        Assert.True(AgentModes.TryNormalize("plan", out var plan));
        Assert.Equal("plan", plan);

        Assert.True(AgentModes.TryNormalize("  ASK ", out var ask));
        Assert.Equal("ask", ask);

        // Blank is "the caller said nothing", NOT "the caller asked for agent". Storing a default
        // here would make those two indistinguishable on every row created before modes existed.
        Assert.True(AgentModes.TryNormalize(null, out var absent));
        Assert.Null(absent);

        Assert.False(AgentModes.TryNormalize("architect", out _));
        Assert.False(AgentModes.TryNormalize("readonly", out _));
    }
}
