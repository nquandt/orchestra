namespace Orchestra.Domain.Models;

/// <summary>
/// Tenant: the isolation boundary for multi-tenancy. Supports two deployment postures (shared / dedicated).
/// Tenant resolution comes from the identity provider claim, never from a request header or path.
/// </summary>
public class Tenant
{
    public string Id { get; set; } = Guid.NewGuid().ToString("N")[..12];
    public string Name { get; set; } = string.Empty;
    public string Slug { get; set; } = string.Empty;
    /// <summary>Identity provider tenant id (e.g., Entra tid); null for self-serve signup tenants.</summary>
    public string? IdpTenantId { get; set; }
    /// <summary>Status: "active" or "suspended". Non-active tenants are denied at scope construction.</summary>
    public string Status { get; set; } = TenantStatuses.Active;
    /// <summary>Deployment posture: "shared" (many tenants per deployment) or "dedicated" (one per deployment, pinned by config).</summary>
    public string Mode { get; set; } = TenancyModes.Shared;
    /// <summary>
    /// The team new rows land in when the writer has no more specific one. Phase 6 replaces this as the
    /// primary answer with real team membership; it remains the fallback for principals in no team.
    /// </summary>
    public string? DefaultTeamId { get; set; }
    public DateTime CreatedAt { get; set; } = DateTime.UtcNow;
}
