namespace Orchestra.Domain.Models;

/// <summary>What a harness id means, for the surfaces that have to name one.</summary>
/// <param name="Id">The value stored in <see cref="Job.Harness"/>.</param>
public readonly record struct HarnessInfo(string Id, string Name, string Description);

/// <summary>
/// The harnesses this deployment advertises.
///
/// <para><b>This list does not validate anything.</b> The API does not choose the worker image and
/// cannot know what it has installed, so an unknown <see cref="Job.Harness"/> is stored as given and
/// the worker fails the job with the id named — exactly as <see cref="Job.Model"/> behaves against
/// Foundry deployments. What this list is for is the picker: a UI should not hardcode what the
/// backend supports.</para>
///
/// <para>It mirrors <c>Orchestra.Harness/src/harness-registry.ts</c>, which is the authority.
/// <c>HarnessRegistryConformanceTests</c> reads that file and fails if the two disagree — two lists
/// in two languages drift silently, and the drift presents as a picker offering an agent the worker
/// cannot start.</para>
/// </summary>
public static class HarnessCatalog
{
    /// <summary>Null on a Jobs row means this. Never change without a migration and a backfill.</summary>
    public const string DefaultId = "orca";

    public const string OrcaAcpId = "orca-acp";

    public static readonly HarnessInfo[] All =
    [
        new(DefaultId, "Orca (built-in)", "Orchestra's own agent, running in the worker process."),
        new(OrcaAcpId, "Orca over ACP", "Orchestra's own agent as a subprocess speaking the Agent Client Protocol."),
    ];

    public static bool IsKnown(string? id) =>
        string.IsNullOrWhiteSpace(id) || All.Any(h => string.Equals(h.Id, id.Trim(), StringComparison.OrdinalIgnoreCase));
}
