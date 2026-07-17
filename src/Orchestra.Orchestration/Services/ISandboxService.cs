using Orchestra.Domain.Models;

namespace Orchestra.Orchestration.Services;

public interface ISandboxService
{
    Task<SandboxInfo> ProvisionAsync(Job job, GitCredential? credential = null, CancellationToken ct = default);
    Task StopAsync(string containerId, CancellationToken ct = default);
    Task DeleteAsync(string containerId, CancellationToken ct = default);

    /// <summary>ACA/Docker lifecycle state (e.g. Running, Stopped), or null when unknown.</summary>
    Task<string?> TryGetLifecycleStateAsync(string containerId, CancellationToken ct = default);
}

public record SandboxInfo(string ContainerId, string Host, int Port, string? Secret = null);
