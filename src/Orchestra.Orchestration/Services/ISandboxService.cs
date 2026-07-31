using Orchestra.Domain.Models;

namespace Orchestra.Orchestration.Services;

public interface ISandboxService
{
    /// <param name="jobToken">
    /// The job-bound agent token to inject as ORCA_TOKEN. Null means none could be minted, in which
    /// case the sandbox gets no API credential at all — an agent that cannot prove which job it is
    /// must not fall back to a broader one.
    /// </param>
    Task<SandboxInfo> ProvisionAsync(Job job, GitCredential? credential = null, MintedJobToken? jobToken = null, CancellationToken ct = default);
    Task StopAsync(string containerId, CancellationToken ct = default);
    Task DeleteAsync(string containerId, CancellationToken ct = default);

    /// <summary>ACA/Docker lifecycle state (e.g. Running, Stopped), or null when unknown.</summary>
    Task<string?> TryGetLifecycleStateAsync(string containerId, CancellationToken ct = default);
}

public record SandboxInfo(string ContainerId, string Host, int Port, string? Secret = null);
