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
    /// <summary>
    /// What a NULL <see cref="Job.Harness"/> runs in a worker sandbox.
    ///
    /// <para>Changed from <c>orca</c> to <c>orca-acp</c> when ACP became the default path: an agent
    /// we drive over the protocol ourselves is the only way the client half stays honest, and a
    /// consumer bringing their own agent then walks a path we use every day rather than one kept
    /// alive by tests.</para>
    ///
    /// <para><b>No backfill was needed and none should ever be done.</b> A stored NULL means
    /// "whatever this platform's default is", not "orca" — which is exactly what let this move
    /// without touching a single historical row. A job that wants the built-in specifically stores
    /// <c>orca</c> explicitly. The worker resolves the same way
    /// (<c>harness-registry.ts defaultHarnessId</c>), and the local TUI still defaults to
    /// in-process because a subprocess there is pure overhead.</para>
    /// </summary>
    public const string DefaultId = "orca-acp";

    /// <summary>The built-in in-process harness. Still the local TUI's default, and the parity oracle.</summary>
    public const string InProcessId = "orca";

    public const string OrcaAcpId = "orca-acp";

    public static readonly HarnessInfo[] All =
    [
        new(OrcaAcpId, "Orca", "Orchestra's own agent, over the Agent Client Protocol."),
        new(InProcessId, "Orca (in-process)", "Orchestra's own agent running inside the worker. No protocol hop."),
    ];

    public static bool IsKnown(string? id) =>
        string.IsNullOrWhiteSpace(id) || All.Any(h => string.Equals(h.Id, id.Trim(), StringComparison.OrdinalIgnoreCase));
}
